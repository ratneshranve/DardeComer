import crypto from 'crypto';
import ms from 'ms';
import { FoodOtp } from './otp.model.js';
import { config } from '../../config/env.js';
import { logger } from '../../utils/logger.js';
import { SmsDeliveryError, ValidationError } from '../auth/errors.js';

const generateOtpCode = () => {
    const code = crypto.randomInt(1000, 9999);
    return String(code);
};

const SMS_TIMEOUT_MS = 20000;

/**
 * Sends SMS via SMS India Hub API. Throws SmsDeliveryError unless the SMS is accepted.
 * Never log the request URL: it contains the API key and the OTP.
 * @param {string} phone - mobile number, with or without country code
 * @param {string} otp
 */
const sendSmsViaIndiaHub = async (phone, otp) => {
    // 91 + last 10 digits (a 10-digit number may itself start with 91)
    const msisdn = `91${String(phone || '').replace(/\D/g, '').slice(-10)}`;
    const maskedPhone = `******${msisdn.slice(-4)}`;

    // EXACT DLT TEMPLATE provided by user:
    // "Welcome to the ##var## powered by Appzeto.Your OTP for registration is ##var##.BGADEC"
    const message = `Welcome to the Dar De Comer powered by Appzeto.Your OTP for registration is ${otp}.BGADEC`;

    let status = 'none';
    let errorCode = 'none';
    try {
        // SMS_INDIA_HUB_URL points to the Cloudflare relay when the server cannot reach SMS India Hub
        const baseUrl = String(process.env.SMS_INDIA_HUB_URL || '').trim() || 'https://cloud.smsindiahub.in';

        // Query param names are case-sensitive per SOP
        const url = new URL('/vendorsms/pushsms.aspx', baseUrl);
        url.searchParams.append('APIKey', config.smsApiKey);
        url.searchParams.append('sid', config.smsSenderId);
        url.searchParams.append('msisdn', msisdn);
        // DO NOT append msg here, we will append it manually to ensure %20 encoding instead of +
        url.searchParams.append('gwid', '2');
        url.searchParams.append('fl', '0');
        if (config.smsIndiaHubUsername) {
            url.searchParams.append('uname', config.smsIndiaHubUsername);
        }
        if (config.smsDltTemplateId) {
            url.searchParams.append('DLT_TE_ID', config.smsDltTemplateId);
        }
        if (config.smsPeId) {
            url.searchParams.append('PE_ID', config.smsPeId);
        }

        const finalUrl = url.toString() + '&msg=' + encodeURIComponent(message);

        // No automatic retry: after a timeout the customer could receive two messages
        const response = await fetch(finalUrl, { signal: AbortSignal.timeout(SMS_TIMEOUT_MS) });
        status = response.status;
        const resultText = await response.text();

        // SMS India Hub can return HTTP 200 even for errors; only ErrorCode 000 means accepted
        let parsed = null;
        try { parsed = JSON.parse(resultText); } catch (_) { /* plain text means an error */ }
        errorCode = parsed?.ErrorCode || 'none';

        if (response.ok && errorCode === '000') {
            logger.info(`[SMS] OTP accepted for ${maskedPhone}`);
            return;
        }
        logger.error(`[SMS] Not accepted for ${maskedPhone}: HTTP ${status}, code ${errorCode}`);
    } catch (error) {
        // Log the error name only; messages can include the request URL
        logger.error(`[SMS] Request failed for ${maskedPhone}: ${error.name}, HTTP ${status}`);
    }
    throw new SmsDeliveryError('We could not send the OTP. Please try again.');
};

export const createOrUpdateOtp = async (phone) => {
    const existing = await FoodOtp.findOne({ phone });
    const now = new Date();

    // Rate Limiting Logic
    if (existing) {
        const windowMs = (config.otpRateWindow || 600) * 1000;
        const isInWindow = now - existing.lastRequestAt < windowMs;

        if (isInWindow) {
            if (existing.requestCount >= (config.otpRateLimit || 3)) {
                logger.warn(`Rate limit exceeded for phone ${phone}`);
                throw new ValidationError(`Too many OTP requests. Please try again after ${Math.ceil(windowMs / 60000)} minutes.`);
            }
            existing.requestCount += 1;
        } else {
            // Reset count if window has passed
            existing.requestCount = 1;
        }
    }

    let otp;
    if (config.useDefaultOtp) {
        otp = '1234';
        logger.info(`Default OTP mode enabled – OTP is ${otp} for phone ${phone}`);
    } else {
        otp = generateOtpCode();
    }

    // Expiry calculation: prioritize seconds, then minutes, then fallback to MS string
    let ttlMs;
    if (config.otpExpirySeconds) {
        ttlMs = config.otpExpirySeconds * 1000;
    } else if (config.otpExpiryMinutes) {
        ttlMs = config.otpExpiryMinutes * 60 * 1000;
    } else {
        ttlMs = ms(config.otpExpiry || '5m');
    }
    const expiresAt = new Date(now.getTime() + ttlMs);

    if (existing) {
        existing.otp = otp;
        existing.expiresAt = expiresAt;
        existing.attempts = 0;
        existing.lastRequestAt = now;
        await existing.save();
    } else {
        await FoodOtp.create({ 
            phone, 
            otp, 
            expiresAt,
            requestCount: 1,
            lastRequestAt: now
        });
    }

    // Only send SMS if not in default OTP mode
    if (!config.useDefaultOtp) {
        await sendSmsViaIndiaHub(phone, otp);
    }

    return otp;
};

export const verifyOtp = async (phone, otp) => {
    const record = await FoodOtp.findOne({ phone });
    if (!record) {
        return { valid: false, reason: 'OTP not found' };
    }

    if (record.expiresAt < new Date()) {
        return { valid: false, reason: 'OTP expired' };
    }

    if (record.attempts >= config.otpMaxAttempts) {
        return { valid: false, reason: 'Max attempts exceeded' };
    }

    record.attempts += 1;

    if (record.otp !== otp) {
        await record.save();
        return { valid: false, reason: 'Invalid OTP' };
    }

// nodemon trigger
    await record.deleteOne();
    return { valid: true };
};

