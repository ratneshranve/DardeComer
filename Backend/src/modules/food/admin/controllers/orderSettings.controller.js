import { FoodOrderSettings, getOrCreateOrderSettings } from '../models/orderSettings.model.js';
import { FoodOrder } from '../../orders/models/order.model.js';
import { validateOrderSettingsDto } from '../validators/orderSettings.validator.js';
import { sendResponse } from '../../../../utils/response.js';

export async function getOrderSettings(_req, res, next) {
    try {
        const orderSettings = await getOrCreateOrderSettings();
        return sendResponse(res, 200, 'Order settings fetched successfully', { orderSettings });
    } catch (error) {
        next(error);
    }
}

export async function updateOrderSettings(req, res, next) {
    try {
        const dto = validateOrderSettingsDto(req.body);
        const orderSettings = await FoodOrderSettings.findOneAndUpdate(
            { key: 'default' },
            { $set: dto },
            { new: true, upsert: true, setDefaultsOnInsert: true, runValidators: true }
        ).lean();

        // Turning the feature off also releases orders that are already waiting.
        if (!dto.autoCancelEnabled) {
            await FoodOrder.updateMany(
                { orderStatus: 'created', acceptBy: { $ne: null } },
                { $set: { acceptBy: null } }
            );
        }
        return sendResponse(res, 200, 'Order settings saved successfully', { orderSettings });
    } catch (error) {
        next(error);
    }
}
