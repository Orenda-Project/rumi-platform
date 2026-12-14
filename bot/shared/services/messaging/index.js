/**
 * messaging/index.js — channel driver router.
 *
 *   CHANNEL_DRIVER=meta     → Meta WhatsApp Cloud API (needs WHATSAPP_TOKEN + PHONE_NUMBER_ID + ...)
 *   CHANNEL_DRIVER=baileys  → (default) sandbox WhatsApp Web driver, no Meta account needed
 *
 * Plus any additive channels (Slack, Discord, ...) whose own env vars are
 * present (see feature-availability.js#resolveActiveChannels) — these run
 * CONCURRENTLY alongside the one resolved WhatsApp-family driver, not instead
 * of it. A deployment with none configured loads exactly one driver, exactly
 * as before this router existed.
 *
 * Every driver exposes the identical method surface the rest of the bot
 * already depends on (see bot/shared/services/whatsapp.service.js, now a thin
 * facade over this file) — mirrors the shared/services/queue/index.js
 * driver-selector pattern. Unknown/unset CHANNEL_DRIVER resolution (including
 * backward-compat inference for pre-existing Meta deployments) lives in
 * feature-availability.js's resolveChannelDriver so the config file stays the
 * single source of truth for that decision; this file just requires the
 * result and logs when the raw env value didn't name a real driver.
 *
 * Dispatch: every exported method takes the same first argument every
 * existing call site already passes (`to`/`from` — a bare WhatsApp phone
 * number, or, for an additive channel, a "<prefix>:<id>" identifier minted
 * once by that channel's inbound adapter — see channel-registry.js). A bare
 * phone number has no prefix and routes to the resolved WhatsApp driver,
 * unchanged; ~500 existing call sites need zero changes because of this.
 */

const { DRIVERS, DEFAULT_DRIVER, driverForIdentifier } = require('./channel-registry');
const {
  resolveChannelDriver, resolveActiveChannels, isChannelSwitchedOff, ADDITIVE_CHANNEL_REQUIRED_VARS,
} = require('../../config/feature-availability');
const { logToFile } = require('../../utils/logger');
const ModelBudget = require('../limits/model-budget');
const OutboundLanguage = require('./outbound-language-guard');

async function mutedSend() {
  return false;
}

const rawDriver = (process.env.CHANNEL_DRIVER || '').trim().toLowerCase();
const whatsappDriverName = resolveChannelDriver(process.env);

if (rawDriver && !Object.prototype.hasOwnProperty.call(DRIVERS, rawDriver)) {
  logToFile(
    `⚠️  Unknown CHANNEL_DRIVER="${rawDriver}" — falling back to ${whatsappDriverName}. Valid values: ${Object.keys(DRIVERS).join(' | ')}.`,
    { level: 'warn' }
  );
}

const activeChannelNames = resolveActiveChannels(process.env);
const whatsappDriver = require(DRIVERS[whatsappDriverName]);

const additiveDrivers = {};
for (const name of activeChannelNames) {
  additiveDrivers[name] = require(DRIVERS[name]);
}
// Channels the operator switched off: not loaded, but their identifiers are
// still recognised so a send to one fails instead of reaching WhatsApp.
const pausedChannelNames = Object.keys(ADDITIVE_CHANNEL_REQUIRED_VARS)
  .filter((name) => isChannelSwitchedOff(name, process.env));

/**
 * The export IS the WhatsApp-family driver object itself (via a Proxy), not
 * a fresh plain object copying its methods over — this matters beyond style:
 * meta-channel.service.js has ~13 internal cross-method calls
 * (sendImageFromUrl calling this.sendImage, etc.), and existing tests
 * jest.spyOn() the facade to intercept exactly those calls
 * (tests/whatsapp/send-image-from-url.test.js). A copied-methods router
 * object is a DIFFERENT object than the driver class, so `this` inside the
 * driver's own methods would still correctly resolve to the driver (runtime
 * behavior is fine either way), but spying on the copy would no longer
 * intercept the driver's internal calls (a real regression, verified while
 * building this). Proxying the driver directly preserves identity for the
 * common (no additive channel involved) case, so every existing call site,
 * spy, and `instanceof`-adjacent assumption keeps working unchanged.
 *
 * The trap only special-cases actual send methods, and only when `to` (the
 * proxied call's first argument) carries an additive-channel prefix — every
 * other property access (extra static properties, non-send methods) falls
 * straight through to the real WhatsApp driver via Reflect.get, untouched.
 */
module.exports = new Proxy(whatsappDriver, {
  get(target, prop, receiver) {
    const original = Reflect.get(target, prop, receiver);
    // The model budget ran out while handling this message: its remaining
    // sends (the handler's own apology) are dropped, and the inbound path
    // says "busy" once instead (limits/model-budget.js). Only inside such a
    // message; everywhere else this is one cheap check.
    if (typeof original === 'function' && typeof prop === 'string' && prop.startsWith('send') && ModelBudget.isMuted()) {
      return mutedSend;
    }
    const routes = typeof original === 'function'
      && (Object.keys(additiveDrivers).length > 0 || pausedChannelNames.length > 0);
    // A test double installed on the driver (jest.spyOn(WhatsAppService, ...))
    // is handed back as itself, as before the guard, so the spy stays usable.
    const guarded = typeof original === 'function' && OutboundLanguage.GUARDED_METHODS.includes(prop)
      && original._isMockFunction !== true;
    if (!routes && !guarded) {
      return original;
    }
    // Calls made through this proxy run on the real driver, so a driver's own
    // internal calls (this.sendImage from sendImageFromUrl) skip the proxy.
    const ownThis = (self) => (self === receiver ? target : self);

    // Picks the driver call for a recipient. Throws synchronously for a channel
    // that is not running, exactly as before the language guard existed.
    function sendFor(self, to) {
      const driverName = routes ? driverForIdentifier(to) : null;
      if (!driverName) return (args) => original.apply(ownThis(self), args);

      // A prefixed identifier never falls through to WhatsApp, even when its
      // channel is not running: a queued report for a Matrix teacher whose
      // channel is switched off must fail loudly, not go to a phone number
      // "matrix:@...".
      const driver = additiveDrivers[driverName];
      if (!driver) {
        throw new Error(`Channel "${driverName}" is not running (switched off or not configured) (identifier: ${to})`);
      }
      if (typeof driver[prop] !== 'function') {
        throw new Error(`Channel driver "${driverName}" has no method "${String(prop)}" (identifier: ${to})`);
      }
      return (args) => driver[prop](...args);
    }

    if (!guarded) {
      return function routed(...args) { return sendFor(this, args[0])(args); };
    }
    // A teacher who chose a language never reads English: the text of this
    // send is translated into theirs first when it reads as English
    // (outbound-language-guard.js). Never blocks or fails the send.
    return function languageGuarded(...args) {
      const send = sendFor(this, args[0]);
      return OutboundLanguage.guardSendArgs(prop, args).then(send);
    };
  },
});
