/**
 * Meta WhatsApp Cloud API channel driver — the production-tier driver.
 *
 * This is a MECHANICAL LIFT of bot/shared/services/whatsapp.service.js (which
 * is now a thin facade over messaging/index.js). The only intentional edits are
 * require-path depth fixes, since this file sits one directory deeper than the
 * original.
 *
 * MAINTENANCE: because it is a copy, it goes stale if the upstream service
 * changes. That already bit once — this branch was cut before
 * `feat(languages): add Indian-language support` landed on main, so the first
 * lift carried a hardcoded 10-language list while main had moved to the shared
 * config/supported-languages.js with region filtering. Re-lift from the CURRENT
 * whatsapp.service.js when rebasing, and let
 * tests/messaging/channel-driver-parity.test.js + the require-time assertion in
 * baileys-channel.service.js catch any method the Baileys driver hasn't caught
 * up with.
 */
const axios = require('axios');
const { autoDetectRows } = require('../../config/language-policy');
const FormData = require('form-data');
const fs = require('fs');
const { WHATSAPP_TOKEN, PHONE_NUMBER_ID, TEMP_DIR } = require('../../utils/constants');
const { logToFile } = require('../../utils/logger');
const { redactUrl } = require('../../utils/redact-url');
const { downloadFromR2, extractKeyFromUrl } = require('../../storage/r2');
const { privateTempPath, removePrivateTemp } = require('../../utils/private-temp');
const { digestingStream } = require('../../utils/upload-digest');
const { audioKind } = require('./audio-kind');

// Prefer ASSET_BASE_URL; fall back to legacy ASSETS_BASE_URL. Empty when
// neither is set — the carousel template builder below guards against that.
const ASSETS_BASE_URL = (process.env.ASSET_BASE_URL || process.env.ASSETS_BASE_URL || '').replace(/\/$/, '');
const GRAPH_API_VERSION = process.env.GRAPH_API_VERSION || 'v21.0';
const GRAPH_API_BASE = `https://graph.facebook.com/${GRAPH_API_VERSION}`;

/**
 * WhatsApp Service
 * Handles all WhatsApp Cloud API interactions
 */
class WhatsAppService {
  /**
   * Remove emotion tags from text
   * @param {string} text - Text that may contain emotion tags like [warmly], [thoughtfully], etc.
   * @returns {string} Text with emotion tags removed
   * @private
   */
  static _removeEmotionTags(text) {
    // Remove emotion tags like [warmly], [thoughtfully], [enthusiastically], etc.
    // Also handles tags with spaces inside like [warm ly]
    return text.replace(/\[[a-zA-Z\s]+\]\s*/g, '').trim();
  }

  /**
   * Send a text message via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {string} message - Message text
   * @returns {Promise<boolean>}
   */
  static async sendMessage(to, message) {
    try {
      // Remove emotion tags from text messages (they're only for voice)
      const cleanMessage = this._removeEmotionTags(message);

      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            to: to,
            type: 'text',
            text: { body: cleanMessage },
          }),
        }
      );

      const data = await response.json();
      if (!response.ok) {
        logToFile('❌ Error sending WhatsApp message', { responseData: data });
        return false;
      }
      logToFile('✅ WhatsApp message sent', { messageId: data?.messages?.[0]?.id });
      return true;
    } catch (error) {
      logToFile('❌ Exception sending WhatsApp message', { error: error.message });
      return false;
    }
  }

  /**
   * Send text and RETURN THE MESSAGE ID, optionally as a quoted reply.
   *
   * Every other send helper here returns a boolean, which is fine when nothing
   * needs to refer back to the message. The video quiz does: an audio option's
   * label is sent as a quoted reply to the clip it names (Meta:
   * context.message_id), because otherwise a column of near-identical voice
   * notes and a column of labels are related only by luck — a child cannot tell
   * which "Sound 2" belongs to which recording. That needs the id of the
   * message we just sent.
   *
   * Additive: no existing caller is affected.
   *
   * @param {string} to
   * @param {string} message
   * @param {Object} [opts] { contextMessageId }
   * @returns {Promise<string|null>} the sent message's id, or null on failure
   */
  static async sendTextReturningId(to, message, opts = {}) {
    try {
      const cleanMessage = this._removeEmotionTags(message);
      const payload = {
        messaging_product: 'whatsapp',
        to,
        type: 'text',
        text: { body: cleanMessage },
      };
      if (opts.contextMessageId) {
        payload.context = { message_id: opts.contextMessageId };
      }
      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }
      );
      const data = await response.json();
      if (!response.ok) {
        logToFile('❌ Error sending WhatsApp message (returning id)', { responseData: data });
        return null;
      }
      return data?.messages?.[0]?.id || null;
    } catch (error) {
      logToFile('❌ Exception sending WhatsApp message (returning id)', { error: error.message });
      return null;
    }
  }

  /**
   * Send audio from a URL and return the message id.
   * Same reason as sendTextReturningId: the option label must quote this clip.
   */
  static async sendAudioFromUrlReturningId(to, audioUrl) {
    try {
      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp', to, type: 'audio',
            audio: { link: audioUrl },
          }),
        }
      );
      const data = await response.json();
      if (!response.ok) {
        logToFile('❌ Error sending WhatsApp audio (returning id)', { responseData: data });
        return null;
      }
      return data?.messages?.[0]?.id || null;
    } catch (error) {
      logToFile('❌ Exception sending WhatsApp audio (returning id)', { error: error.message });
      return null;
    }
  }

  /**
   * Send a reaction to a message
   * @param {string} to - Recipient phone number
   * @param {string} messageId - Message ID to react to
   * @param {string} emoji - Emoji to send (default: ❤️)
   * @returns {Promise<boolean>}
   */
  static async sendReaction(to, messageId, emoji = '❤️') {
    try {
      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: to,
            type: 'reaction',
            reaction: {
              message_id: messageId,
              emoji: emoji,
            },
          }),
        }
      );

      const data = await response.json();
      if (!response.ok) {
        logToFile('Error sending reaction', data);
        return false;
      }
      logToFile('Reaction sent successfully', { emoji, messageId });
      return true;
    } catch (error) {
      logToFile('Error sending reaction', { error: error.message });
      return false;
    }
  }

  /**
   * Show typing indicator and mark message as read
   * @param {string} to - Recipient phone number
   * @param {string} messageId - Message ID
   * @returns {Promise<boolean>}
   */
  static async showTypingIndicator(to, messageId) {
    try {
      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            status: 'read',
            message_id: messageId,
            typing_indicator: {
              type: 'text',
            },
          }),
        }
      );

      const data = await response.json();
      if (!response.ok) {
        logToFile('Error showing typing indicator', data);
        return false;
      }
      logToFile('Typing indicator shown');
      return true;
    } catch (error) {
      logToFile('Error showing typing indicator', { error: error.message });
      return false;
    }
  }

  /**
   * Start continuous typing indicator that lasts until response is sent
   * The typing indicator will be refreshed every 20 seconds to keep it active
   * @param {string} to - Recipient phone number
   * @param {string} messageId - Message ID
   * @returns {Object} Controller object with stop() method to stop the typing indicator
   */
  static startContinuousTypingIndicator(to, messageId) {
    // Show typing indicator immediately
    this.showTypingIndicator(to, messageId);

    // Refresh typing indicator every 20 seconds (before the 25 second timeout)
    const intervalId = setInterval(() => {
      this.showTypingIndicator(to, messageId);
    }, 20000); // 20 seconds

    // Return a controller object to stop the typing indicator
    return {
      stop: () => {
        clearInterval(intervalId);
        logToFile('Continuous typing indicator stopped');
      }
    };
  }

  /**
   * Get media metadata (including duration for audio/video files)
   * @param {string} mediaId - Media ID from WhatsApp
   * @returns {Promise<Object>} Media metadata including url, mime_type, size, and duration (for audio/video)
   */
  static async getMediaInfo(mediaId) {
    try {
      const mediaUrlResponse = await axios.get(
        `${GRAPH_API_BASE}/${mediaId}`,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
          },
        }
      );

      return mediaUrlResponse.data;
    } catch (error) {
      logToFile('❌ Error getting WhatsApp media info', { error: error.message });
      throw error;
    }
  }

  /**
   * Download media from WhatsApp
   * @param {string} mediaId - Media ID from WhatsApp
   * @returns {Promise<Buffer>}
   */
  static async downloadMedia(mediaId) {
    try {
      // Get media URL
      const mediaInfo = await this.getMediaInfo(mediaId);
      const mediaUrl = mediaInfo.url;

      // Download media file
      const mediaResponse = await axios.get(mediaUrl, {
        headers: {
          'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
        },
        responseType: 'arraybuffer',
      });

      return Buffer.from(mediaResponse.data);
    } catch (error) {
      logToFile('❌ Error downloading WhatsApp media', { error: error.message });
      throw error;
    }
  }

  /**
   * Send a document via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {string} filePath - Path to the document file
   * @param {string} filename - Filename to display
   * @param {string} caption - Document caption
   * @returns {Promise<boolean>}
   */
  static async sendDocument(to, filePath, filename, caption) {
    try {
      // Determine MIME type based on file extension
      const ext = filename.toLowerCase().split('.').pop();
      const mimeTypes = {
        'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'xls': 'application/vnd.ms-excel',
        'pdf': 'application/pdf',
        'doc': 'application/msword',
        'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
      };
      const contentType = mimeTypes[ext] || 'application/octet-stream';

      // Upload document to WhatsApp. The stream is read only when the body goes
      // out, so it is hashed as it is read: the sha recorded for this path is of
      // the bytes the recipient gets (upload-digest.js). form-data cannot measure
      // a wrapped stream, so the length is given. The size is taken first: a
      // missing file then fails here, before a stream exists whose error nobody hears.
      const knownLength = fs.statSync(filePath).size;
      const formData = new FormData();
      formData.append('file', digestingStream(fs.createReadStream(filePath), filePath), {
        contentType: contentType,
        filename: filename,
        knownLength,
      });
      formData.append('messaging_product', 'whatsapp');

      const uploadResponse = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/media`,
        formData,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            ...formData.getHeaders(),
          },
        }
      );

      const mediaId = uploadResponse.data.id;

      // Send document message
      const sendResponse = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          messaging_product: 'whatsapp',
          to: to,
          type: 'document',
          document: {
            id: mediaId,
            caption: caption,
            filename: filename
          },
        },
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('Document sent successfully', { response: sendResponse.data });
      return true;
    } catch (error) {
      logToFile('Error sending document', {
        error: error.message,
        errorDetails: error.response?.data
      });
      return false;
    }
  }

  /**
   * Send an audio message via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {Buffer} audioBuffer - Audio file buffer
   * @param {string} tempDir - Temporary directory for files
   * @returns {Promise<boolean>}
   */
  static async sendAudio(to, audioBuffer, tempDir) {
    let temp = null;
    try {
      // Save audio to a temp file in a directory of its own. The upload reads
      // the file only when the request body goes out, so a clock-named path
      // would be shared (and overwritten, or unlinked) by another send in the
      // same millisecond.
      // An Ogg Opus note (the voice gateway's Soniox voice) is sent as a WhatsApp voice message; an MP3
      // is sent exactly as before.
      const kind = audioKind(audioBuffer);
      temp = privateTempPath(tempDir, `audio.${kind.ext}`, 'audio-');
      const audioPath = temp.filePath;
      fs.writeFileSync(audioPath, audioBuffer);

      // Upload media to WhatsApp
      const formData = new FormData();
      formData.append('file', fs.createReadStream(audioPath), {
        contentType: kind.isOgg ? 'audio/ogg' : 'audio/mpeg',
        filename: `audio.${kind.ext}`,
      });
      formData.append('messaging_product', 'whatsapp');
      if (kind.isOgg) formData.append('type', 'audio/ogg');

      const uploadResponse = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/media`,
        formData,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            ...formData.getHeaders(),
          },
        }
      );

      const mediaId = uploadResponse.data.id;

      // Send audio message
      const sendResponse = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          messaging_product: 'whatsapp',
          to: to,
          type: 'audio',
          // Meta draws a voice message only when the send says voice: true.
          audio: kind.isOgg ? { id: mediaId, voice: true } : { id: mediaId },
        },
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('Audio message sent successfully', { response: sendResponse.data });
      return true;
    } catch (error) {
      logToFile('❌ Error sending audio message', {
        error: error.message,
        errorDetails: error.response?.data
      });
      return false;
    } finally {
      // Clean up on failure too
      removePrivateTemp(temp);
    }
  }

  /**
   * Send a document from URL via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {string} documentUrl - URL of the document in R2 storage
   * @param {string} filename - Filename for the document
   * @param {string} caption - Optional caption
   * @returns {Promise<boolean>}
   */
  static async sendDocumentFromUrl(to, documentUrl, filename, caption) {
    const tempDir = TEMP_DIR;
    let temp = null;

    try {
      // Extract R2 key from URL and download using R2 client
      logToFile('Downloading document from R2', { documentUrl: redactUrl(documentUrl) });
      const key = extractKeyFromUrl(documentUrl);
      const documentBuffer = await downloadFromR2(key);

      // Save to a temp file in a directory of its own: sendDocument streams the
      // file after an await, and a path built from the clock and the display
      // name is shared by two sends of the same file in the same millisecond.
      temp = privateTempPath(tempDir, filename || 'document', 'doc-');
      const tempFilePath = temp.filePath;
      fs.writeFileSync(tempFilePath, documentBuffer);

      logToFile('Document downloaded from R2, sending to WhatsApp', { tempFilePath, size: documentBuffer.length });

      // Use existing sendDocument method
      return await this.sendDocument(to, tempFilePath, filename, caption);
    } catch (error) {
      logToFile('❌ Error sending document from URL', {
        error: redactUrl(error.message),
        documentUrl: redactUrl(documentUrl),
        stack: error.stack
      });
      return false;
    } finally {
      removePrivateTemp(temp);
    }
  }

  /**
   * Send audio from URL via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {string} audioUrl - URL of the audio file in R2 storage
   * @returns {Promise<boolean>}
   */
  static async sendAudioFromUrl(to, audioUrl) {
    const tempDir = TEMP_DIR;

    try {
      // Extract R2 key from URL and download using R2 client
      logToFile('Downloading audio from R2', { audioUrl: redactUrl(audioUrl) });
      const key = extractKeyFromUrl(audioUrl);
      const audioBuffer = await downloadFromR2(key);

      logToFile('Audio downloaded from R2, sending to WhatsApp', { audioSize: audioBuffer.length });

      // Use existing sendAudio method
      return await this.sendAudio(to, audioBuffer, tempDir);
    } catch (error) {
      logToFile('❌ Error sending audio from URL', {
        error: redactUrl(error.message),
        audioUrl: redactUrl(audioUrl),
        stack: error.stack
      });
      return false;
    }
  }

  /**
   * Send an image from a (typically R2) URL via WhatsApp.
   * R2 URLs are private — WhatsApp can't fetch them directly (see the R2 note
   * in sendImageWithButtons) — so we download the bytes and hand the temp file
   * to sendImage, which uploads it to the Media API. Mirrors sendDocumentFromUrl
   * and sendAudioFromUrl.
   * @param {string} to - Recipient phone number
   * @param {string} imageUrl - URL of the image in R2 storage
   * @param {string} caption - Optional caption
   * @returns {Promise<boolean>}
   */
  static async sendImageFromUrl(to, imageUrl, caption = '') {
    const tempDir = TEMP_DIR;
    let temp = null;

    try {
      // Extract R2 key from URL and download using R2 client
      logToFile('Downloading image from R2', { imageUrl: redactUrl(imageUrl) });
      const key = extractKeyFromUrl(imageUrl);
      const imageBuffer = await downloadFromR2(key);

      // Save to a temp file in a directory of its own: sendImage streams the
      // file after an await, so a clock-named path would be shared by another
      // send in the same millisecond.
      temp = privateTempPath(tempDir, 'image.png', 'img-');
      const tempFilePath = temp.filePath;
      fs.writeFileSync(tempFilePath, imageBuffer);

      logToFile('Image downloaded from R2, sending to WhatsApp', { tempFilePath, size: imageBuffer.length });

      // tempFilePath contains '/' so sendImage takes the upload-file branch.
      return await this.sendImage(to, tempFilePath, caption);
    } catch (error) {
      logToFile('❌ Error sending image from URL', {
        error: redactUrl(error.message),
        imageUrl: redactUrl(imageUrl),
        stack: error.stack
      });
      return false;
    } finally {
      removePrivateTemp(temp);
    }
  }

  /**
   * Send an approved WhatsApp template message.
   * Used for paid utility/marketing sends outside the 24h customer-service
   * window (e.g. the quiz invite to cold parents). The template must already be
   * approved in the WABA — a clone without it registered gets a clear Meta
   * "template not found" error logged here and a false return (the caller
   * continues); it is a deployment-config gap, not a code bug.
   * @param {string} to - Recipient phone number
   * @param {string} templateName - Approved template name
   * @param {string} languageCode - Template language code (e.g. 'en', 'ur')
   * @param {Array} components - Template components (header/body/button params)
   * @returns {Promise<boolean>}
   */
  static async sendTemplate(to, templateName, languageCode, components = []) {
    try {
      const payload = {
        messaging_product: 'whatsapp',
        to,
        type: 'template',
        template: {
          name: templateName,
          language: { code: languageCode },
          ...(components && components.length ? { components } : {}),
        },
      };

      const response = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        payload,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('✅ Template message sent', {
        to: to.slice(-4),
        templateName,
        languageCode,
        response: response.data,
      });
      return true;
    } catch (error) {
      logToFile('❌ Error sending template message', {
        error: error.message,
        errorDetails: error.response?.data,
        templateName,
        languageCode,
      });
      return false;
    }
  }

  /**
   * Send a video message via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {Buffer} videoBuffer - Video file buffer
   * @param {string} tempDir - Temporary directory for files
   * @param {string} caption - Optional caption for the video
   * @returns {Promise<boolean>}
   */
  static async sendVideo(to, videoBuffer, tempDir, caption = '') {
    let temp = null;
    try {
      // Save video to a temp file in a directory of its own. The upload reads
      // the file only when the request body goes out, so a clock-named path
      // would be shared (and overwritten, or unlinked) by another send in the
      // same millisecond.
      temp = privateTempPath(tempDir, 'video.mp4', 'video-');
      const videoPath = temp.filePath;
      fs.writeFileSync(videoPath, videoBuffer);

      logToFile('Uploading video to WhatsApp', { size: videoBuffer.length, path: videoPath });

      // Upload media to WhatsApp
      const formData = new FormData();
      formData.append('file', fs.createReadStream(videoPath), {
        contentType: 'video/mp4',
        filename: 'video.mp4',
      });
      formData.append('messaging_product', 'whatsapp');

      const uploadResponse = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/media`,
        formData,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            ...formData.getHeaders(),
          },
        }
      );

      const mediaId = uploadResponse.data.id;
      logToFile('Video uploaded to WhatsApp', { mediaId });

      // Send video message
      const messagePayload = {
        messaging_product: 'whatsapp',
        to: to,
        type: 'video',
        video: {
          id: mediaId,
        },
      };

      // Add caption if provided
      if (caption) {
        messagePayload.video.caption = caption;
      }

      const sendResponse = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        messagePayload,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('✅ Video message sent successfully', { response: sendResponse.data });
      return true;
    } catch (error) {
      logToFile('❌ Error sending video message', {
        error: error.message,
        errorDetails: error.response?.data
      });
      return false;
    } finally {
      // Clean up on failure too
      removePrivateTemp(temp);
    }
  }

  /**
   * Send video from URL via WhatsApp (downloads from R2 first)
   * @param {string} to - Recipient phone number
   * @param {string} videoUrl - URL of the video file in R2 storage
   * @param {string} caption - Optional caption for the video
   * @returns {Promise<boolean>}
   */
  static async sendVideoFromUrl(to, videoUrl, caption = '') {
    const tempDir = TEMP_DIR;

    try {
      // Extract R2 key from URL and download using R2 client
      logToFile('📹 Downloading video from R2', { videoUrl: redactUrl(videoUrl) });
      const key = extractKeyFromUrl(videoUrl);
      const videoBuffer = await downloadFromR2(key);

      logToFile('Video downloaded from R2, sending to WhatsApp', { videoSize: videoBuffer.length });

      // Use existing sendVideo method
      return await this.sendVideo(to, videoBuffer, tempDir, caption);
    } catch (error) {
      logToFile('❌ Error sending video from URL', {
        error: redactUrl(error.message),
        videoUrl: redactUrl(videoUrl),
        stack: error.stack
      });
      return false;
    }
  }

  /**
   * Send an image via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {string} mediaIdOrPath - Either a WhatsApp media ID or path to image file
   * @param {string} caption - Optional caption
   * @returns {Promise<boolean>}
   */
  static async sendImage(to, mediaIdOrPath, caption = '') {
    const path = require('path');

    try {
      let mediaId;

      // Check if mediaIdOrPath is a file path or media ID
      // Media IDs are numeric strings, file paths contain slashes or backslashes
      const isFilePath = mediaIdOrPath.includes('/') || mediaIdOrPath.includes('\\');

      if (isFilePath) {
        // Upload image to WhatsApp
        logToFile('Uploading image from file', { path: mediaIdOrPath });
        const formData = new FormData();
        const ext = path.extname(mediaIdOrPath).toLowerCase();
        const contentType = ext === '.png' ? 'image/png' : 'image/jpeg';

        formData.append('file', fs.createReadStream(mediaIdOrPath), {
          contentType: contentType,
          filename: path.basename(mediaIdOrPath),
        });
        formData.append('messaging_product', 'whatsapp');

        const uploadResponse = await axios.post(
          `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/media`,
          formData,
          {
            headers: {
              'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
              ...formData.getHeaders(),
            },
          }
        );

        mediaId = uploadResponse.data.id;
        logToFile('Image uploaded to WhatsApp', { mediaId });
      } else {
        // Use provided media ID
        mediaId = mediaIdOrPath;
        logToFile('Using cached image media ID', { mediaId });
      }

      // Send image message
      const sendResponse = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          messaging_product: 'whatsapp',
          to: to,
          type: 'image',
          image: {
            id: mediaId,
            caption: caption,
          },
        },
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('Image sent successfully', { response: sendResponse.data });
      return true;
    } catch (error) {
      logToFile('❌ Error sending image', {
        error: error.message,
        errorDetails: error.response?.data
      });
      return false;
    }
  }

  /**
   * Send an animated sticker via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {string} mediaIdOrPath - Either a WhatsApp media ID or path to WebP sticker file
   * @returns {Promise<boolean>}
   */
  static async sendSticker(to, mediaIdOrPath) {
    const path = require('path');

    try {
      let mediaId;

      // Check if mediaIdOrPath is a file path or media ID
      // Media IDs are numeric strings, file paths contain slashes or backslashes
      const isFilePath = mediaIdOrPath.includes('/') || mediaIdOrPath.includes('\\');

      if (isFilePath) {
        // Stickers are optional. The repo ships `bot/marketing/` with a README
        // but no binary assets — the cloner brings their own (or skips the
        // feature). If the file isn't there, log once and return false so the
        // caller can move on without crashing the bot.
        if (!fs.existsSync(mediaIdOrPath)) {
          logToFile('Sticker file not found — skipping sticker send (cosmetic)', {
            path: mediaIdOrPath,
            hint: 'Add a WebP sticker at this path, or set LOADING_STICKER_MEDIA_ID in .env to use a pre-uploaded Meta media ID.',
          });
          return false;
        }

        // Upload WebP sticker to WhatsApp
        logToFile('Uploading sticker from file', { path: mediaIdOrPath });
        const formData = new FormData();

        formData.append('file', fs.createReadStream(mediaIdOrPath), {
          contentType: 'image/webp',
          filename: path.basename(mediaIdOrPath),
        });
        formData.append('messaging_product', 'whatsapp');

        const uploadResponse = await axios.post(
          `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/media`,
          formData,
          {
            headers: {
              'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
              ...formData.getHeaders(),
            },
          }
        );

        mediaId = uploadResponse.data.id;
        logToFile('Sticker uploaded to WhatsApp', { mediaId });
      } else {
        // Use provided media ID
        mediaId = mediaIdOrPath;
        logToFile('Using cached sticker media ID', { mediaId });
      }

      // Send sticker message
      const sendResponse = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: to,
          type: 'sticker',
          sticker: {
            id: mediaId
          }
        },
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('Sticker sent successfully', { response: sendResponse.data });
      return true;
    } catch (error) {
      logToFile('❌ Error sending sticker', {
        error: error.message,
        errorDetails: error.response?.data
      });
      return false;
    }
  }

  /**
   * Send an interactive button message via WhatsApp
   * @param {string} to - Recipient phone number
   * @param {Object} options - Button message options
   * @param {string} options.body - Message body text
   * @param {Array<{id: string, title: string}>} options.buttons - Array of buttons (max 3)
   * @returns {Promise<boolean>}
   */
  static async sendInteractiveButtons(to, options) {
    try {
      const { body, buttons } = options;

      // WhatsApp allows max 3 buttons
      if (buttons.length > 3) {
        logToFile('⚠️ Too many buttons, WhatsApp allows max 3', { count: buttons.length });
        return false;
      }

      // Format buttons for WhatsApp API
      const formattedButtons = buttons.map(btn => ({
        type: 'reply',
        reply: {
          id: btn.id,
          title: btn.title.substring(0, 20) // WhatsApp button title max 20 chars
        }
      }));

      const response = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          messaging_product: 'whatsapp',
          recipient_type: 'individual',
          to: to,
          type: 'interactive',
          interactive: {
            type: 'button',
            body: {
              text: body
            },
            action: {
              buttons: formattedButtons
            }
          }
        },
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('Interactive button message sent successfully', { response: response.data });
      return true;
    } catch (error) {
      logToFile('❌ Error sending interactive button message', {
        error: error.message,
        errorDetails: error.response?.data
      });
      return false;
    }
  }

  /**
   * Send image with interactive reply buttons (for vocabulary questions)
   * Word-level comprehension assessment
   * Fixed R2 private URL issue - now downloads from R2 first, uploads to WhatsApp
   * @param {string} to - Recipient phone number
   * @param {string} imageUrl - URL of image (R2 or public URL)
   * @param {string} bodyText - Question text (e.g., "Which picture shows 'tree'?")
   * @param {Array<{id: string, title: string}>} buttons - Array of buttons (max 3)
   * @returns {Promise<boolean>}
   */
  static async sendImageWithButtons(to, imageUrl, bodyText, buttons) {
    const tempDir = TEMP_DIR;
    let temp = null;

    try {
      // WhatsApp allows max 3 buttons
      if (buttons.length > 3) {
        logToFile('⚠️ Too many buttons for image message, WhatsApp allows max 3', { count: buttons.length });
        return false;
      }

      // Format buttons for WhatsApp API
      const formattedButtons = buttons.map(btn => ({
        type: 'reply',
        reply: {
          id: btn.id,
          title: btn.title.substring(0, 20) // WhatsApp button title max 20 chars
        }
      }));

      // Check if this is an R2 URL (private endpoint)
      // R2 URLs contain "r2.cloudflarestorage.com" - WhatsApp can't download from these
      // We need to download first, then upload to WhatsApp to get a media_id
      const isR2Url = imageUrl.includes('r2.cloudflarestorage.com');
      let imageHeader;

      if (isR2Url) {
        logToFile('📥 Downloading image from R2 (private URL)', { imageUrl: redactUrl(imageUrl) });

        // Extract R2 key and download using credentials
        const key = extractKeyFromUrl(imageUrl);
        const imageBuffer = await downloadFromR2(key);

        // Save to a temp file in a directory of its own: the upload streams the
        // file after an await, so a clock-named path would be shared by another
        // send in the same millisecond.
        temp = privateTempPath(tempDir, 'vocabulary.png', 'vocab-');
        const tempFilePath = temp.filePath;
        fs.writeFileSync(tempFilePath, imageBuffer);

        logToFile('📤 Uploading image to WhatsApp Media API', { size: imageBuffer.length });

        // Upload to WhatsApp Media API
        const formData = new FormData();
        formData.append('file', fs.createReadStream(tempFilePath), {
          contentType: 'image/png',
          filename: 'vocabulary.png',
        });
        formData.append('messaging_product', 'whatsapp');

        const uploadResponse = await axios.post(
          `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/media`,
          formData,
          {
            headers: {
              'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
              ...formData.getHeaders(),
            },
          }
        );

        const mediaId = uploadResponse.data.id;
        logToFile('✅ Image uploaded to WhatsApp', { mediaId });

        // Clean up temp file (the finally below covers a failed upload)
        removePrivateTemp(temp);
        temp = null;

        // Use media ID instead of link
        imageHeader = { id: mediaId };
      } else {
        // Public URL - WhatsApp can download directly
        imageHeader = { link: imageUrl };
      }

      const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: to,
        type: 'interactive',
        interactive: {
          type: 'button',
          header: {
            type: 'image',
            image: imageHeader
          },
          body: { text: bodyText },
          action: {
            buttons: formattedButtons
          }
        }
      };

      const response = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        payload,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('✅ Image with buttons sent successfully', {
        response: response.data,
        imageUrl: redactUrl(imageUrl),
        usedMediaId: isR2Url,
        buttonCount: buttons.length
      });
      return true;
    } catch (error) {
      logToFile('❌ Error sending image with buttons', {
        error: redactUrl(error.message),
        errorDetails: error.response?.data,
        imageUrl: redactUrl(imageUrl)
      });
      return false;
    } finally {
      removePrivateTemp(temp);
    }
  }

  /**
   * Send interactive list message (used for Reading Assessment)
   * Supports WhatsApp Interactive Lists with sections and rows
   * @param {string} to - WhatsApp phone number (with country code)
   * @param {object} listData - List configuration object
   * @returns {Promise<boolean>} Success status
   */
  static async sendInteractiveMessage(to, listData) {
    try {
      // Extract from nested structure (reading-assessment.service.js passes action.sections)
      const { header, body, footer, action } = listData;
      const { button, sections } = action || {};

      // Validate sections (WhatsApp allows max 10 sections, max 10 total rows)
      if (!sections || sections.length === 0) {
        logToFile('⚠️ No sections provided for interactive list', { listData });
        return false;
      }

      if (sections.length > 10) {
        logToFile('⚠️ Too many sections, WhatsApp allows max 10', { count: sections.length });
        return false;
      }

      // Count total rows across all sections
      const totalRows = sections.reduce((sum, section) => sum + (section.rows?.length || 0), 0);
      if (totalRows > 10) {
        logToFile('⚠️ Too many rows, WhatsApp allows max 10 total', { count: totalRows });
        return false;
      }

      const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: to,
        type: 'interactive',
        interactive: {
          type: 'list',
          body: {
            text: body.text || body // Support both {text: '...'} and direct string
          },
          action: {
            button: button || 'Options',
            sections: sections
          }
        }
      };

      // Add optional header and footer
      if (header) {
        payload.interactive.header = {
          type: header.type || 'text',
          text: header.text || header // Support both {type: 'text', text: '...'} and direct string
        };
      }

      if (footer) {
        payload.interactive.footer = {
          text: footer.text || footer // Support both {text: '...'} and direct string
        };
      }

      const response = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        payload,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('✅ Interactive list message sent successfully', { response: response.data });
      return true;
    } catch (error) {
      logToFile('❌ Error sending interactive list message', {
        error: error.message,
        errorDetails: error.response?.data
      });
      return false;
    }
  }

  /**
   * Send a WhatsApp Flow
   * @param {string} to - Recipient phone number
   * @param {object} flowData - Flow configuration
   * @param {string} flowData.flowId - Flow ID (e.g., '819028084215847')
   * @param {string} flowData.header - Header text
   * @param {string} flowData.body - Body text
   * @param {string} flowData.footer - Footer text (optional)
   * @param {string} flowData.buttonText - CTA button text (default: 'Start')
   * @param {string} flowData.screen - Initial screen to navigate to (default: 'READING_ASSESSMENT')
   * @param {string} flowData.flowToken - Custom flow token for data endpoint (optional, auto-generated if not provided)
   * @returns {Promise<boolean>} Success status
   */
  static async sendFlow(to, flowData) {
    try {
      const { flowId, header, body, footer, buttonText = 'Start', screen, flowToken } = flowData;

      if (!flowId) {
        logToFile('❌ Flow ID is required', { flowData });
        return false;
      }

      // Determine flow action mode:
      // - If screen is specified: use 'navigate' with flow_action_payload.screen (static flows)
      // - If no screen but flowToken exists: use 'data_exchange' (endpoint-based flows with data_api_version 3.0+)
      const useDataExchange = !screen && flowToken;
      const flowAction = useDataExchange ? 'data_exchange' : 'navigate';

      const parameters = {
        flow_message_version: '3',
        flow_token: flowToken || `flow_${Date.now()}`,
        flow_id: flowId,
        flow_cta: buttonText,
        flow_action: flowAction
      };

      // Only add flow_action_payload with screen for navigate mode
      if (!useDataExchange) {
        parameters.flow_action_payload = {
          screen: screen || 'READING_ASSESSMENT' // Default for backward compatibility
        };
      }

      const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: to,
        type: 'interactive',
        interactive: {
          type: 'flow',
          header: header ? { type: 'text', text: header } : undefined,
          body: { text: body },
          footer: footer ? { text: footer } : undefined,
          action: {
            name: 'flow',
            parameters: parameters
          }
        }
      };

      // Remove undefined fields
      if (!payload.interactive.header) delete payload.interactive.header;
      if (!payload.interactive.footer) delete payload.interactive.footer;

      logToFile('📤 Sending WhatsApp Flow', {
        to,
        flowId,
        header,
        body,
        hasCustomFlowToken: !!flowToken
      });

      const response = await axios.post(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        payload,
        {
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
        }
      );

      logToFile('✅ WhatsApp Flow sent successfully', {
        response: response.data,
        flowId
      });

      return true;
    } catch (error) {
      logToFile('❌ Error sending WhatsApp Flow', {
        error: error.message,
        errorDetails: error.response?.data,
        flowData
      });
      return false;
    }
  }

  /**
   * Send language selection interactive list
   * Allows users to choose their preferred language via /language command
   *
   * @param {string} to - Recipient phone number
   * @param {string} currentLanguage - User's current language for bilingual header
   * @returns {Promise<boolean>}
   */
  static async sendLanguageSelectionList(to, currentLanguage = 'en', region = null) {
    try {
      // The language form (every country, every language) when configured.
      const { sendLanguageForm } = require('../language-form.service');
      if (await sendLanguageForm(to, (flowData) => this.sendFlow(to, flowData))) return true;

      logToFile('Sending language selection list', { to, currentLanguage, region });

      const { LANGUAGES, SUPPORTED_LANGUAGES } = require('../../config/supported-languages');

      // Resolve which languages to offer from the region's config (fail-open).
      // Single-deployment/per-user-region: India users see Indian languages,
      // everyone else sees the default set. WhatsApp interactive lists allow at
      // most 10 rows total; we reserve one for Auto-detect, so cap codes at 9.
      const DEFAULT_PICKER_CODES = require('../../config/supported-languages').pickerDefaultCodes();
      let codes = DEFAULT_PICKER_CODES;
      try {
        const RegionFeaturesService = require('../region-features.service');
        const feats = await RegionFeaturesService.getRegionFeatures(region);
        const fromRegion = Array.isArray(feats.supported_languages)
          ? feats.supported_languages.filter((c) => SUPPORTED_LANGUAGES.includes(c))
          : [];
        // Use the region's list only if it is more specific than the trivial
        // ['en'] fail-open default; otherwise keep the full default picker set.
        if (fromRegion.length > 1) codes = fromRegion;
      } catch (e) {
        logToFile('Language picker: region lookup failed, using default set', { error: e.message });
      }

      const autoRows = autoDetectRows({ id: 'lang_auto', title: 'Auto-detect', description: 'Let me detect your language automatically' });
      const MAX_LANG_ROWS = 10 - autoRows.length; // WhatsApp's 10-row cap, minus the Auto-detect row when shown
      if (codes.length > MAX_LANG_ROWS) {
        logToFile('Language picker: truncating to WhatsApp 10-row limit', { region, shown: MAX_LANG_ROWS, total: codes.length });
        codes = codes.slice(0, MAX_LANG_ROWS);
      }

      const languageRows = [
        ...autoRows,
        ...codes.map((code) => ({
          id: `lang_${code}`,
          title: (LANGUAGES[code]?.native || code).slice(0, 24),
          description: `${LANGUAGES[code]?.english || code} language`.slice(0, 72),
        })),
      ];

      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify({
            messaging_product: 'whatsapp',
            recipient_type: 'individual',
            to: to,
            type: 'interactive',
            interactive: {
              type: 'list',
              header: {
                type: 'text',
                text: 'Select Language'
              },
              body: {
                text: 'Choose your preferred language. I will respond in this language for all conversations.'
              },
              footer: {
                text: 'You can change this anytime by typing /language'
              },
              action: {
                button: 'Languages',
                sections: [
                  {
                    title: 'Available Languages',
                    rows: languageRows
                  }
                ]
              }
            }
          }),
        }
      );

      const data = await response.json();
      if (!response.ok) {
        logToFile('❌ Error sending language selection list', { error: data });
        return false;
      }

      logToFile('✅ Language selection list sent successfully', { messageId: data.messages?.[0]?.id });
      return true;
    } catch (error) {
      logToFile('❌ Error sending language selection list', {
        error: error.message
      });
      return false;
    }
  }

  /**
   * Build style carousel payload for video style selection
   * Issue #35: Video Style Selection via WhatsApp Carousel
   * @param {string} to - Recipient phone number
   * @returns {Object} WhatsApp template message payload
   */
  static buildStyleCarouselPayload(to) {
    const assetsBase = process.env.ASSETS_BASE_URL || '';
    // Issue #35: Style sample images stored in template (uploaded via Meta Business Suite)
    // The template uses pre-uploaded images, we just need to provide button payloads
    return {
      messaging_product: 'whatsapp',
      to: to,
      type: 'template',
      template: {
        name: 'video_style_selection',
        language: { code: 'en' },
        components: [
          {
            type: 'CAROUSEL',
            cards: [
              // Card 1: Photorealistic
              {
                card_index: 0,
                components: [
                  {
                    type: 'HEADER',
                    parameters: [{ type: 'image', image: { link: `${assetsBase}/carousel/style_photorealistic.png` } }]
                  },
                  {
                    type: 'BUTTON',
                    sub_type: 'QUICK_REPLY',
                    index: 0,
                    parameters: [{ type: 'payload', payload: 'style_photorealistic' }]
                  }
                ]
              },
              // Card 2: Infographic
              {
                card_index: 1,
                components: [
                  {
                    type: 'HEADER',
                    parameters: [{ type: 'image', image: { link: `${assetsBase}/carousel/style_infographic.png` } }]
                  },
                  {
                    type: 'BUTTON',
                    sub_type: 'QUICK_REPLY',
                    index: 0,
                    parameters: [{ type: 'payload', payload: 'style_infographic' }]
                  }
                ]
              },
              // Card 3: Cartoon
              {
                card_index: 2,
                components: [
                  {
                    type: 'HEADER',
                    parameters: [{ type: 'image', image: { link: `${assetsBase}/carousel/style_cartoon.png` } }]
                  },
                  {
                    type: 'BUTTON',
                    sub_type: 'QUICK_REPLY',
                    index: 0,
                    parameters: [{ type: 'payload', payload: 'style_cartoon' }]
                  }
                ]
              },
              // Card 4: Sketch
              {
                card_index: 3,
                components: [
                  {
                    type: 'HEADER',
                    parameters: [{ type: 'image', image: { link: `${assetsBase}/carousel/style_sketch.png` } }]
                  },
                  {
                    type: 'BUTTON',
                    sub_type: 'QUICK_REPLY',
                    index: 0,
                    parameters: [{ type: 'payload', payload: 'style_sketch' }]
                  }
                ]
              }
            ]
          }
        ]
      }
    };
  }

  /**
   * Send style selection carousel for video generation
   * Issue #35: Video Style Selection via WhatsApp Carousel
   * Falls back to interactive list if carousel template fails
   * @param {string} to - Recipient phone number
   * @returns {Promise<boolean>}
   */
  static async sendStyleCarousel(to) {
    try {
      const payload = this.buildStyleCarouselPayload(to);

      logToFile('Attempting to send style carousel template', {
        to,
        templateName: 'video_style_selection'
      });

      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        logToFile('❌ Style carousel template FAILED - using fallback list', {
          to,
          errorCode: data.error?.code,
          errorMessage: data.error?.message,
          errorDetails: data.error?.error_data?.details
        });

        // Fallback to interactive list (no images, but always works)
        return await this.sendStyleListFallback(to);
      }

      logToFile('✅ Style carousel sent successfully', {
        to,
        messageId: data.messages?.[0]?.id
      });
      return true;
    } catch (error) {
      logToFile('❌ Style carousel exception - using fallback list', {
        to,
        error: error.message,
        stack: error.stack
      });

      // Fallback to interactive list on any exception
      return await this.sendStyleListFallback(to);
    }
  }

  /**
   * Fallback: Send style selection as interactive list (no images)
   * Used when carousel template fails (template not approved, rate limited, etc.)
   * Issue #35: Fallback for carousel template failures
   * @param {string} to - Recipient phone number
   * @returns {Promise<boolean>}
   */
  static async sendStyleListFallback(to) {
    try {
      logToFile('Sending style selection via interactive list fallback', { to });

      const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: to,
        type: 'interactive',
        interactive: {
          type: 'list',
          header: {
            type: 'text',
            text: '🎨 Choose Video Style'
          },
          body: {
            text: 'Select a visual style for your educational video. Each style creates a different look and feel.'
          },
          footer: {
            text: 'Tap to see options'
          },
          action: {
            button: 'View Styles',
            sections: [
              {
                title: 'Video Styles',
                rows: [
                  {
                    id: 'style_photorealistic',
                    title: 'Photorealistic',
                    description: 'Camera-quality, HDR, 8K realistic images'
                  },
                  {
                    id: 'style_infographic',
                    title: 'Infographic',
                    description: 'TED-Ed/Kurzgesagt flat vector style'
                  },
                  {
                    id: 'style_cartoon',
                    title: 'Cartoon',
                    description: 'Pixar-inspired animated characters'
                  },
                  {
                    id: 'style_sketch',
                    title: 'Sketch',
                    description: 'Whiteboard hand-drawn style'
                  }
                ]
              }
            ]
          }
        }
      };

      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload),
        }
      );

      const data = await response.json();

      if (!response.ok) {
        logToFile('❌ Style list fallback also FAILED', {
          to,
          errorCode: data.error?.code,
          errorMessage: data.error?.message
        });
        return false;
      }

      logToFile('✅ Style list fallback sent successfully', {
        to,
        messageId: data.messages?.[0]?.id
      });
      return true;
    } catch (error) {
      logToFile('❌ Style list fallback exception', {
        to,
        error: error.message
      });
      return false;
    }
  }

  // ============================================================================
  // Feature Menu Carousel Methods
  // ============================================================================

  /**
   * Feature video header handles from Resumable Upload API
   * These are used when SENDING the carousel template
   * Uploaded via: STAGING=true node scripts/templates/upload-menu-videos.js
   */
  static FEATURE_VIDEO_HANDLES = {
    lesson_plan: '4:bGVzc29uX3BsYW5fZmVhdHVyZV92Nl8yLjV4Lm1wNA==:dmlkZW8vbXA0:ARav8vOKJTl5fnsg-nyyevkOuJ6IUNuVnBK7dpP7ovG1JQLDtdoLbCUKPR19cCvnTiG_MMS32k59APiBaDeOMHtZaARSn3A1mVPS1O3vaGQRxw:e:1767013579:2002410153890842:100089382537557:ARZS6wFbgGvGa7H0wsg',
    coaching: '4:Y29hY2hpbmdfZmVhdHVyZV92aWRlby5tcDQ=:dmlkZW8vbXA0:ARYspNEUJd49DiAZgZuDbHWKHzFjMpYafHMMrYoUDLTdt-xSXHo9wMZxuPZLyJW1ADiofQ-Z5mL7WC-j-unLohNTLj1X0XvO2-nVIycdtQDTjQ:e:1767013583:2002410153890842:100089382537557:ARZtLT_ZnRdQFfjPmKw',
    reading: '4:cmVhZGluZ19mZWF0dXJlX3ZpZGVvXzIuNXgubXA0:dmlkZW8vbXA0:ARZ3vuitHyzNqImAOjoyY07n_JtcAmVFF0iK_q082zoFg3Z0Id9bxI40Dt0z2cUDVMqKKLkpzGonh2vkQkRBGK4fZqrrVNSn7DW4ctDuzhnUQg:e:1767013588:2002410153890842:100089382537557:ARatYbIdUUYco3hSeoU'
  };

  /**
   * Build feature menu carousel payload
   * Follows same pattern as buildStyleCarouselPayload - includes HEADER params
   * @param {string} to - Recipient phone number
   * @returns {Object} WhatsApp template message payload
   */
  static buildFeatureMenuCarouselPayload(to) {
    // v3: 4 cards - Lesson Plans, Video Generation, Coaching, Reading.
    // Video previews require an ASSET_BASE_URL (or legacy ASSETS_BASE_URL).
    // If neither is configured, the carousel still ships but with the video
    // preview URLs deliberately empty — Meta rejects the send rather than
    // letting a broken example-host URL go out.
    if (!ASSETS_BASE_URL) {
      logToFile('⚠️ ASSET_BASE_URL not configured — feature menu carousel videos will be empty', { to });
    }
    return {
      messaging_product: 'whatsapp',
      to: to,
      type: 'template',
      template: {
        name: 'feature_menu_carousel_v3',
        language: { code: 'en' },
        components: [
          {
            type: 'CAROUSEL',
            cards: [
              // Card 1: Lesson Plans
              {
                card_index: 0,
                components: [
                  {
                    type: 'HEADER',
                    parameters: [{ type: 'video', video: { link: `${ASSETS_BASE_URL}/videos/lesson-plans.mp4` } }]
                  },
                  {
                    type: 'BUTTON',
                    sub_type: 'QUICK_REPLY',
                    index: 0,
                    parameters: [{ type: 'payload', payload: 'menu_lesson_plan' }]
                  }
                ]
              },
              // Card 2: Video Generation
              {
                card_index: 1,
                components: [
                  {
                    type: 'HEADER',
                    parameters: [{ type: 'video', video: { link: `${ASSETS_BASE_URL}/videos/video-generation-v2.mp4` } }]
                  },
                  {
                    type: 'BUTTON',
                    sub_type: 'QUICK_REPLY',
                    index: 0,
                    parameters: [{ type: 'payload', payload: 'menu_video' }]
                  }
                ]
              },
              // Card 3: Classroom Coaching
              {
                card_index: 2,
                components: [
                  {
                    type: 'HEADER',
                    parameters: [{ type: 'video', video: { link: `${ASSETS_BASE_URL}/videos/classroom-coaching.mp4` } }]
                  },
                  {
                    type: 'BUTTON',
                    sub_type: 'QUICK_REPLY',
                    index: 0,
                    parameters: [{ type: 'payload', payload: 'menu_coaching' }]
                  }
                ]
              },
              // Card 4: Reading Assessment
              {
                card_index: 3,
                components: [
                  {
                    type: 'HEADER',
                    parameters: [{ type: 'video', video: { link: `${ASSETS_BASE_URL}/videos/reading-assessment.mp4` } }]
                  },
                  {
                    type: 'BUTTON',
                    sub_type: 'QUICK_REPLY',
                    index: 0,
                    parameters: [{ type: 'payload', payload: 'menu_reading' }]
                  }
                ]
              }
            ]
          }
        ]
      }
    };
  }

  /**
   * Send feature menu carousel
   * @param {string} to - Recipient phone number
   * @returns {Promise<boolean>}
   */
  static async sendFeatureMenuCarousel(to) {
    try {
      logToFile('Sending feature menu carousel', { to });

      const payload = this.buildFeatureMenuCarouselPayload(to);

      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload)
        }
      );

      const data = await response.json();

      if (!response.ok) {
        logToFile('❌ Feature menu carousel failed, using fallback', {
          to,
          error: data.error?.message || 'Unknown error',
          errorCode: data.error?.code,
          errorDetails: JSON.stringify(data.error)
        });
        return await this.sendFeatureMenuListFallback(to);
      }

      logToFile('✅ Feature menu carousel sent successfully', {
        to,
        messageId: data.messages?.[0]?.id
      });
      return true;
    } catch (error) {
      logToFile('❌ Feature menu carousel exception', {
        to,
        error: error.message
      });
      return await this.sendFeatureMenuListFallback(to);
    }
  }

  /**
   * Fallback: Send feature menu as interactive list (no videos)
   * Used when carousel template is not approved or fails
   * @param {string} to - Recipient phone number
   * @returns {Promise<boolean>}
   */
  static async sendFeatureMenuListFallback(to) {
    try {
      logToFile('Sending feature menu list fallback', { to });

      const payload = {
        messaging_product: 'whatsapp',
        recipient_type: 'individual',
        to: to,
        type: 'interactive',
        interactive: {
          type: 'list',
          header: {
            type: 'text',
            text: "Here's what I can do!"
          },
          body: {
            text: "I'm your Rumi assistant. I can help you with lesson plans, classroom coaching, reading assessments, and more. Choose a feature to get started:"
          },
          footer: {
            text: 'Tap to see options'
          },
          action: {
            button: 'View Features',
            sections: [
              {
                title: 'My Features',
                rows: [
                  {
                    id: 'menu_lesson_plan',
                    title: 'Lesson Plans',
                    description: 'Create detailed PDF lesson plans'
                  },
                  {
                    id: 'menu_coaching',
                    title: 'Classroom Coaching',
                    description: 'Get teaching feedback from recordings'
                  },
                  {
                    id: 'menu_reading',
                    title: 'Reading Assessment',
                    description: 'Test student reading fluency'
                  },
                  {
                    id: 'menu_video',
                    title: 'AI Video Generation',
                    description: 'Create educational videos'
                  },
                  {
                    id: 'menu_other',
                    title: 'Ask Anything',
                    description: 'General teaching questions'
                  }
                ]
              }
            ]
          }
        }
      };

      // Built here, so it never passes the messaging router's language guard:
      // localize it for a teacher who chose another language.
      payload.interactive = await require('./outbound-language-guard').localizeInteractiveList(to, payload.interactive);

      const response = await fetch(
        `${GRAPH_API_BASE}/${PHONE_NUMBER_ID}/messages`,
        {
          method: 'POST',
          headers: {
            'Authorization': `Bearer ${WHATSAPP_TOKEN}`,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(payload)
        }
      );

      const data = await response.json();

      if (!response.ok) {
        logToFile('❌ Feature menu list fallback failed', {
          to,
          error: data.error?.message || 'Unknown error',
          errorCode: data.error?.code,
          errorDetails: JSON.stringify(data.error),
          status: response.status
        });
        return false;
      }

      logToFile('✅ Feature menu list fallback sent', {
        to,
        messageId: data.messages?.[0]?.id
      });
      return true;
    } catch (error) {
      logToFile('❌ Feature menu list fallback exception', {
        to,
        error: error.message
      });
      return false;
    }
  }
}

module.exports = WhatsAppService;
module.exports.buildStyleCarouselPayload = WhatsAppService.buildStyleCarouselPayload;
module.exports.sendStyleCarousel = WhatsAppService.sendStyleCarousel;
module.exports.sendStyleListFallback = WhatsAppService.sendStyleListFallback;
module.exports.sendFeatureMenuCarousel = WhatsAppService.sendFeatureMenuCarousel;
module.exports.sendFeatureMenuListFallback = WhatsAppService.sendFeatureMenuListFallback;
