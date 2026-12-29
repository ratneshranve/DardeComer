import mongoose from 'mongoose';

export const AUTO_CANCEL_MIN_MINUTES = 1;
export const AUTO_CANCEL_MAX_MINUTES = 120;

const orderSettingsSchema = new mongoose.Schema(
    {
        key: { type: String, required: true, unique: true, default: 'default' },
        /** Cancel orders the restaurant neither accepts nor rejects in time */
        autoCancelEnabled: { type: Boolean, default: true },
        autoCancelMinutes: {
            type: Number,
            default: 4,
            min: AUTO_CANCEL_MIN_MINUTES,
            max: AUTO_CANCEL_MAX_MINUTES
        }
    },
    { collection: 'food_order_settings', timestamps: true }
);

export const FoodOrderSettings = mongoose.model('FoodOrderSettings', orderSettingsSchema);

/** Returns the single settings document, creating it with defaults the first time. */
export const getOrCreateOrderSettings = () =>
    FoodOrderSettings.findOneAndUpdate(
        { key: 'default' },
        { $setOnInsert: { key: 'default' } },
        { new: true, upsert: true, setDefaultsOnInsert: true }
    ).lean();
