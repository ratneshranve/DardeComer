import { FoodOrder } from '../models/order.model.js';
import { getOrCreateOrderSettings } from '../../admin/models/orderSettings.model.js';
import { logger } from '../../../../utils/logger.js';
import { getIO, rooms } from '../../../../config/socket.js';
import { initiateRazorpayRefund } from '../helpers/razorpay.helper.js';
import * as userWalletService from '../../user/services/userWallet.service.js';
import * as foodTransactionService from './foodTransaction.service.js';
import { enqueueOrderEvent, notifyOwnersSafely } from './order.helpers.js';

const CANCEL_REASON = 'Auto-cancelled: restaurant did not respond in time';
// The restaurant app shows a scheduled order only 30 minutes before its time.
const SCHEDULED_LEAD_MS = 30 * 60 * 1000;
const BATCH_SIZE = 100;

/**
 * Sets the time by which the restaurant must accept or reject the order.
 * Call it when the order becomes visible to the restaurant (placed, or paid online).
 * The deadline is stored on the order, so later settings changes affect only new orders.
 */
export async function setAcceptDeadline(order) {
    try {
        const settings = await getOrCreateOrderSettings();
        if (!settings.autoCancelEnabled) {
            order.acceptBy = null;
            return;
        }
        const visibleAt = order.scheduledAt
            ? new Date(order.scheduledAt).getTime() - SCHEDULED_LEAD_MS
            : 0;
        order.acceptBy = new Date(Math.max(Date.now(), visibleAt) + settings.autoCancelMinutes * 60 * 1000);
    } catch (err) {
        // Never block an order or a payment because of this setting
        logger.error(`[AutoCancel] Could not set deadline for order ${order._id}: ${err.message}`);
    }
}

async function refundOrder(order) {
    const amount = order.pricing.total;
    const refund = { status: 'failed', amount, destination: order.payment.method === 'wallet' ? 'wallet' : 'source' };
    try {
        if (order.payment.method === 'wallet') {
            await userWalletService.refundWalletBalance(
                order.userId,
                amount,
                `Refund for order #${order.order_id || order._id} (restaurant did not respond)`,
                { orderId: order._id }
            );
            refund.status = 'processed';
        } else if (order.payment.razorpay?.paymentId) {
            const result = await initiateRazorpayRefund(order.payment.razorpay.paymentId, amount);
            if (result.success) {
                refund.status = 'processed';
                refund.refundId = result.refundId;
            }
        }
    } catch (err) {
        logger.error(`[AutoCancel] Refund error for order ${order._id}: ${err.message}`);
    }

    const processed = refund.status === 'processed';
    if (processed) refund.processedAt = new Date();
    else logger.error(`[AutoCancel] Refund FAILED for order ${order._id}; manual refund needed`);

    // The refund webhook may already have recorded success; do not overwrite it with a failure.
    await FoodOrder.updateOne(
        { _id: order._id, ...(processed ? {} : { 'payment.refund.status': { $ne: 'processed' } }) },
        { $set: { 'payment.refund': refund, ...(processed ? { 'payment.status': 'refunded' } : {}) } }
    );
    return processed;
}

async function notifyCancelled(order, needsRefund, refunded) {
    const displayId = order.order_id || order._id;
    const orderId = String(order._id);
    let refundText = '';
    if (refunded) {
        refundText = order.payment.method === 'wallet'
            ? ` Your refund of ₹${order.pricing.total} has been credited to your wallet.`
            : ` Your refund of ₹${order.pricing.total} is being processed and will be credited to your original payment method within 5-7 working days.`;
    } else if (needsRefund) {
        refundText = ` Your refund of ₹${order.pricing.total} is pending. Please contact support if you do not receive it.`;
    }
    const title = 'Order Cancelled ❌';
    const userBody = `Order #${displayId} was cancelled because the restaurant did not respond in time.${refundText}`;
    const restaurantBody = `Order #${displayId} was cancelled automatically because it was not accepted in time.`;

    try {
        const io = getIO();
        if (io) {
            const payload = {
                orderMongoId: orderId,
                orderId,
                orderStatus: order.orderStatus,
                cancelledBy: 'system',
                cancelReason: CANCEL_REASON,
                title
            };
            io.to(rooms.user(order.userId)).emit('order_status_update', { ...payload, message: userBody });
            io.to(rooms.restaurant(order.restaurantId)).emit('order_status_update', { ...payload, message: restaurantBody });
        }
    } catch (err) {
        logger.warn(`[AutoCancel] Socket emit failed: ${err.message}`);
    }

    const data = { type: 'order_cancelled', orderId, orderMongoId: orderId, cancelledBy: 'system' };
    const image = 'https://i.ibb.co/3m2Yh7r/Appzeto-Brand-Image.png';
    await notifyOwnersSafely([{ ownerType: 'USER', ownerId: order.userId }], { title, body: userBody, image, data });
    await notifyOwnersSafely([{ ownerType: 'RESTAURANT', ownerId: order.restaurantId }], { title, body: restaurantBody, image, data });
}

async function autoCancelOrder(candidate) {
    const needsRefund =
        candidate.payment?.status === 'paid' &&
        ['razorpay', 'wallet'].includes(candidate.payment?.method) &&
        candidate.payment?.refund?.status !== 'processed';
    const now = new Date();

    // Atomic claim: only one process can cancel, and never after the restaurant has responded.
    const order = await FoodOrder.findOneAndUpdate(
        { _id: candidate._id, orderStatus: 'created', acceptBy: { $ne: null, $lte: now } },
        {
            $set: {
                orderStatus: 'cancelled_by_restaurant',
                cancelledBy: 'restaurant',
                cancellationReason: CANCEL_REASON,
                'dispatch.status': 'cancelled',
                'dispatch.deliveryPartnerId': null,
                // Stays "pending" if the server stops before the refund finishes, so it can be found.
                ...(needsRefund ? { 'payment.refund.status': 'pending', 'payment.refund.amount': candidate.pricing.total } : {})
            },
            $push: {
                statusHistory: { at: now, byRole: 'SYSTEM', from: 'created', to: 'cancelled_by_restaurant', note: CANCEL_REASON }
            }
        },
        { new: true }
    ).lean();
    if (!order) return false;

    const refunded = needsRefund ? await refundOrder(order) : false;

    try {
        await foodTransactionService.updateTransactionStatus(order._id, 'cancelled_by_restaurant', {
            // A failed refund keeps its captured status: the money has not gone back yet.
            status: refunded ? 'refunded' : needsRefund ? undefined : 'failed',
            note: needsRefund && !refunded ? `${CANCEL_REASON} (refund failed)` : CANCEL_REASON,
            recordedByRole: 'SYSTEM'
        });
    } catch (err) {
        logger.warn(`[AutoCancel] Transaction sync failed for order ${order._id}: ${err.message}`);
    }

    enqueueOrderEvent('order_auto_cancelled', { orderMongoId: String(order._id), orderId: String(order._id), reason: CANCEL_REASON });
    await notifyCancelled(order, needsRefund, refunded);
    logger.info(`[AutoCancel] Order ${order._id} cancelled (refund: ${needsRefund ? (refunded ? 'processed' : 'failed') : 'not needed'})`);
    return true;
}

let running = false;

/** Cancels every order whose accept deadline has passed. Runs on a timer from server.js. */
export async function autoCancelUnansweredOrders() {
    if (running) return 0;
    running = true;
    let count = 0;
    try {
        const overdue = await FoodOrder.find({ orderStatus: 'created', acceptBy: { $ne: null, $lte: new Date() } })
            .sort({ acceptBy: 1 })
            .limit(BATCH_SIZE)
            .select('payment pricing')
            .lean();
        for (const candidate of overdue) {
            try {
                if (await autoCancelOrder(candidate)) count += 1;
            } catch (err) {
                logger.error(`[AutoCancel] Order ${candidate._id} failed: ${err.message}`);
            }
        }
    } finally {
        running = false;
    }
    return count;
}
