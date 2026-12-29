import { z } from 'zod';
import { ValidationError } from '../../../../core/auth/errors.js';
import { AUTO_CANCEL_MIN_MINUTES, AUTO_CANCEL_MAX_MINUTES } from '../models/orderSettings.model.js';

const minutesMessage = `Auto-cancel time must be a whole number from ${AUTO_CANCEL_MIN_MINUTES} to ${AUTO_CANCEL_MAX_MINUTES} minutes`;

const schema = z.object({
    autoCancelEnabled: z.boolean({
        required_error: 'autoCancelEnabled is required',
        invalid_type_error: 'autoCancelEnabled must be true or false'
    }),
    autoCancelMinutes: z
        .number({ required_error: minutesMessage, invalid_type_error: minutesMessage })
        .int(minutesMessage)
        .min(AUTO_CANCEL_MIN_MINUTES, minutesMessage)
        .max(AUTO_CANCEL_MAX_MINUTES, minutesMessage)
});

export const validateOrderSettingsDto = (body) => {
    const result = schema.safeParse(body || {});
    if (!result.success) {
        throw new ValidationError(result.error.errors[0].message);
    }
    return result.data;
};
