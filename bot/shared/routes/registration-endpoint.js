/**
 * Registration Flow Endpoint Handler
 *
 * Handles endpoint-based WhatsApp Flow for user registration.
 * Uses data_api_version 3.0 with encrypted data exchange.
 *
 * Flow screens (split-screen + conditional org):
 *   PERSONAL_INFO → REGION_INFO (if the country has regions) → PROFESSIONAL_INFO → SUCCESS (if org != "other")
 *   PERSONAL_INFO → REGION_INFO (if the country has regions) → PROFESSIONAL_INFO → ORG_DETAILS → SUCCESS (if org == "other")
 *   PERSONAL_INFO → PROFESSIONAL_INFO (no regions) → SUCCESS
 *   PERSONAL_INFO → PROFESSIONAL_INFO (no regions) → ORG_DETAILS → SUCCESS (if org == "other")
 *
 * PERSONAL_INFO: full_name, country
 *   Endpoint provides: countries (dropdown data-source; REGISTRATION_COUNTRIES narrows it),
 *   welcome_title and welcome_body (Flow v4: the heading carries BOT_NAME)
 *
 * REGION_INFO: region (countries with a region list: Pakistan, India)
 *   Endpoint provides: regions (that country's regions only) and region_prompt (Flow v4)
 *
 * PROFESSIONAL_INFO: organization, organization_other, school_name, grade, subjects
 *   Endpoint provides: organizations, grades, subjects (dropdown data-sources)
 *
 * SUCCESS: terminal screen
 *   Endpoint provides: welcome_message, portal_message, extension_message_response
 *
 * Key patterns (learned from attendance endpoint bugs):
 * - Response format: {screen, data} ONLY - NO version field
 * - BACK must return ALL declared data fields with values
 * - Check both INIT and init for action names
 * - handlePing returns {data: {status: 'active'}}
 * - Log full JSON responses for debugging
 *
 * Updated: February 16, 2026
 */

const { logToFile } = require('../utils/logger');
const redisService = require('../services/cache/railway-redis.service');
const {
  COUNTRIES_DROPDOWN,
  regionsForCountry,
  regionPromptFor,
  professionalInfoData
} = require('../config/registration-data');

// PERSONAL_INFO's data: the countries and the welcome text (Flow v4 reads the
// heading from here so it carries the deployment's BOT_NAME). Every response
// that shows the screen sends all of it.
function personalInfoData() {
  const { botName } = require('../config/branding');
  return {
    countries: COUNTRIES_DROPDOWN,
    welcome_title: `Welcome to ${botName}!`,
    welcome_body: 'Please register to get started with your AI teaching assistant.',
  };
}

// REGION_INFO's data for a country: its regions and its prompt.
function regionInfoData(country) {
  return { regions: regionsForCountry(country), region_prompt: regionPromptFor(country) };
}

const REDIS_PREFIX = 'reg_flow:';
const REDIS_TTL = 3600; // 1 hour

/**
 * Build the "Your portal is ready at <host>" line for the SUCCESS screen.
 * Returns just the welcome line if PORTAL_URL is unset, so cloners running
 * without a portal don't render a broken example-host string.
 */
function _buildPortalReadyMessage() {
  const { portalUrl } = require('../config/branding');
  const portal = portalUrl();
  if (!portal) return 'Your portal will be available soon.';
  // Strip protocol for readability in the WhatsApp Flow success card.
  const host = portal.replace(/^https?:\/\//, '');
  return `Your portal is ready at ${host}`;
}

/**
 * Handle INIT action - return PERSONAL_INFO screen with country dropdown only
 * Region is now on a separate screen, not included in INIT
 */
async function handleRegistrationInit(userId) {
  logToFile('📝 Registration flow INIT', { userId });

  return {
    screen: 'PERSONAL_INFO',
    data: { ...personalInfoData(), ...(await savedCountryInit(userId)) }
  };
}

/**
 * The country the teacher already gave (the language form saves it), as the
 * form's pre-selected country; empty when there is none or it isn't offered.
 */
async function savedCountryInit(userId) {
  if (!userId) return {};
  try {
    const supabase = require('../config/supabase');
    const { data, error } = await supabase.from('users').select('country').eq('id', userId).maybeSingle();
    if (error) throw new Error(error.message);
    const country = String(data?.country || '').toUpperCase();
    return COUNTRIES_DROPDOWN.some((row) => row.id === country) ? { init_country: country } : {};
  } catch (error) {
    logToFile('⚠️ Registration INIT: saved country lookup failed', { userId, error: error.message });
    return {};
  }
}

/**
 * Handle data_exchange for registration screens
 */
async function handleRegistrationDataExchange(userId, screen, screenData, flowToken) {
  logToFile('📝 Registration flow data_exchange', {
    userId,
    screen,
    screenDataKeys: Object.keys(screenData || {}),
    screenData
  });

  if (screen === 'PERSONAL_INFO') {
    return await handlePersonalInfoSubmit(userId, screenData, flowToken);
  }

  if (screen === 'REGION_INFO') {
    return await handleRegionInfoSubmit(userId, screenData, flowToken);
  }

  if (screen === 'PROFESSIONAL_INFO') {
    return await handleProfessionalInfoSubmit(userId, screenData, flowToken);
  }

  if (screen === 'ORG_DETAILS') {
    return await handleOrgDetailsSubmit(userId, screenData, flowToken);
  }

  logToFile('⚠️ Unknown screen in registration flow', { screen });
  return createErrorResponse('Unknown screen');
}

/**
 * Handle PERSONAL_INFO screen submission
 * Split-screen routing - a country with regions goes to REGION_INFO, others skip to PROFESSIONAL_INFO
 */
async function handlePersonalInfoSubmit(userId, screenData, flowToken) {
  const fullName = (screenData.full_name || '').trim();
  const country = screenData.country || '';

  if (!fullName) {
    return createErrorResponse('Name is required');
  }

  if (!country) {
    return createErrorResponse('Country is required');
  }

  // Store partial registration data in Redis (region not collected yet)
  const regData = {
    full_name: fullName,
    country,
    region: null
  };
  await storeRegData(flowToken, regData);

  // Route based on country: a country with a region list asks for the region
  if (regionsForCountry(country).length > 0) {
    const response = {
      screen: 'REGION_INFO',
      data: regionInfoData(country)
    };

    logToFile('📤 PERSONAL_INFO → REGION_INFO', {
      userId, country, response: JSON.stringify(response)
    });

    return response;
  }

  // No region list for this country → skip directly to PROFESSIONAL_INFO
  const response = {
    screen: 'PROFESSIONAL_INFO',
    data: professionalInfoData(country)
  };

  logToFile('📤 PERSONAL_INFO → PROFESSIONAL_INFO (no regions, skipping region)', {
    userId, country, response: JSON.stringify(response)
  });

  return response;
}

/**
 * Handle REGION_INFO screen submission (countries with a region list)
 * Updates Redis with selected region, navigates to PROFESSIONAL_INFO
 */
async function handleRegionInfoSubmit(userId, screenData, flowToken) {
  const region = screenData.region || null;

  // Get stored data and update with region
  const stored = await getRegData(flowToken);
  stored.region = region;
  await storeRegData(flowToken, stored);

  const response = {
    screen: 'PROFESSIONAL_INFO',
    data: professionalInfoData(stored.country)
  };

  logToFile('📤 REGION_INFO → PROFESSIONAL_INFO', {
    userId, region, response: JSON.stringify(response)
  });

  return response;
}

/**
 * Handle PROFESSIONAL_INFO screen submission
 * Organization is mandatory. If org is "other", navigate to ORG_DETAILS.
 * Otherwise, go directly to SUCCESS.
 */
async function handleProfessionalInfoSubmit(userId, screenData, flowToken) {
  const organization = screenData.organization || '';

  // Organization is mandatory
  if (!organization) {
    return createErrorResponse('Organization is required');
  }

  const stored = await getRegData(flowToken);

  const allData = {
    ...stored,
    organization,
    school_name: (screenData.school_name || '').trim() || null,
    grade: screenData.grade || '',
    subjects: screenData.subjects || []
  };

  // If org is "other", navigate to ORG_DETAILS for custom org name
  if (organization === 'other') {
    await storeRegData(flowToken, allData);

    const response = {
      screen: 'ORG_DETAILS',
      data: {}
    };

    logToFile('📤 PROFESSIONAL_INFO → ORG_DETAILS (org=other)', {
      userId, response: JSON.stringify(response)
    });

    return response;
  }

  // Non-"other" org → go directly to SUCCESS
  await deleteRegData(flowToken);

  const response = {
    screen: 'SUCCESS',
    data: {
      extension_message_response: {
        params: {
          flow_token: flowToken,
          full_name: allData.full_name || '',
          country: allData.country || '',
          region: allData.region || null,
          organization: allData.organization || null,
          organization_other: null,
          school_name: allData.school_name || null,
          grade: allData.grade || '',
          subjects: allData.subjects || []
        }
      },
      welcome_message: `Welcome, ${allData.full_name || 'Teacher'}! Your registration is complete.`,
      portal_message: _buildPortalReadyMessage()
    }
  };

  logToFile('📤 PROFESSIONAL_INFO → SUCCESS', {
    userId, allData, response: JSON.stringify(response)
  });

  return response;
}

/**
 * Handle ORG_DETAILS screen submission
 * Collects custom organization name when user selected "Other".
 * Combines with stored data from Redis and returns SUCCESS.
 */
async function handleOrgDetailsSubmit(userId, screenData, flowToken) {
  const organizationOther = (screenData.organization_other || '').trim();

  // Custom org name is mandatory when "Other" is selected
  if (!organizationOther) {
    return createErrorResponse('Please enter your organization name');
  }

  const stored = await getRegData(flowToken);
  await deleteRegData(flowToken);

  const response = {
    screen: 'SUCCESS',
    data: {
      extension_message_response: {
        params: {
          flow_token: flowToken,
          full_name: stored.full_name || '',
          country: stored.country || '',
          region: stored.region || null,
          organization: stored.organization || 'other',
          organization_other: organizationOther,
          school_name: stored.school_name || null,
          grade: stored.grade || '',
          subjects: stored.subjects || []
        }
      },
      welcome_message: `Welcome, ${stored.full_name || 'Teacher'}! Your registration is complete.`,
      portal_message: _buildPortalReadyMessage()
    }
  };

  logToFile('📤 ORG_DETAILS → SUCCESS', {
    userId, organizationOther, response: JSON.stringify(response)
  });

  return response;
}

/**
 * Handle BACK navigation between screens
 * Updated for split-screen routing
 * Added ORG_DETAILS → PROFESSIONAL_INFO
 */
async function handleRegistrationBack(userId, screen, flowToken) {
  logToFile('📝 Registration flow BACK', { userId, screen });

  // BACK from ORG_DETAILS → PROFESSIONAL_INFO
  if (screen === 'ORG_DETAILS') {
    return {
      screen: 'PROFESSIONAL_INFO',
      data: professionalInfoData((await getRegData(flowToken) || {}).country)
    };
  }

  if (screen === 'REGION_INFO') {
    // REGION_INFO → back to PERSONAL_INFO (countries only, no regions)
    return {
      screen: 'PERSONAL_INFO',
      data: personalInfoData()
    };
  }

  if (screen === 'PROFESSIONAL_INFO') {
    // A country with regions → back to REGION_INFO, else → PERSONAL_INFO
    const stored = await getRegData(flowToken);
    if (regionsForCountry(stored.country).length > 0) {
      return {
        screen: 'REGION_INFO',
        data: regionInfoData(stored.country)
      };
    }

    // No region list → back to PERSONAL_INFO
    return {
      screen: 'PERSONAL_INFO',
      data: personalInfoData()
    };
  }

  // Default: go to PERSONAL_INFO
  return {
    screen: 'PERSONAL_INFO',
    data: personalInfoData()
  };
}

// --- Redis helpers ---

async function storeRegData(flowToken, data) {
  try {
    await redisService.set(`${REDIS_PREFIX}${flowToken}`, JSON.stringify(data), REDIS_TTL);
  } catch (error) {
    logToFile('⚠️ Redis store failed for registration', { flowToken, error: error.message });
  }
}

async function getRegData(flowToken) {
  try {
    // railway-redis.service.js's get() already JSON.parses internally and
    // returns the deserialized value — parsing it again here always threw
    // ("[object Object]" is not valid JSON), silently discarding every
    // teacher's full_name/country/region on every screen after PERSONAL_INFO.
    // Confirmed live, not a guess: registration completed but greeted
    // "Welcome, Teacher!" instead of the name actually collected.
    const data = await redisService.get(`${REDIS_PREFIX}${flowToken}`);
    return data || {};
  } catch (error) {
    logToFile('⚠️ Redis get failed for registration', { flowToken, error: error.message });
    return {};
  }
}

async function deleteRegData(flowToken) {
  try {
    await redisService.set(`${REDIS_PREFIX}${flowToken}`, '{}', 1);
  } catch (error) {
    logToFile('⚠️ Redis delete failed for registration', { flowToken, error: error.message });
  }
}

// --- Error helper ---

function createErrorResponse(message) {
  return {
    data: {
      error: { message }
    }
  };
}

module.exports = {
  handleRegistrationInit,
  handleRegistrationDataExchange,
  handleRegistrationBack,
  createErrorResponse
};
