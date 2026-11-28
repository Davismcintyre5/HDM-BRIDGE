const mongoose = require('mongoose');

const transactionSchema = new mongoose.Schema(
  {
    organizationId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Organization',
      required: true,
      index: true,
    },
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'User',
    },
    subscriptionId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Subscription',
    },
    invoiceId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'Invoice',
      index: true,
    },
    invoiceNumber: {
      type: String,
    },
    type: {
      type: String,
      enum: [
        'subscription',
        'overage',
        'refund',
        'credit',
        'manual',
        'sms_topup',
        'sms_sender_fee',
      ],
      required: true,
    },
    status: {
      type: String,
      enum: ['pending', 'completed', 'failed', 'refunded', 'partially_refunded', 'disputed'],
      default: 'pending',
    },
    amount: {
      type: Number,
      required: true,
      min: 0,
    },
    currency: {
      type: String,
      default: 'USD',
    },
    exchangeRate: {
      type: Number,
      default: 1,
    },
    convertedAmount: {
      type: Number,
      default: 0,
    },
    paymentMethod: {
      type: String,
      enum: ['stripe', 'paypal', 'mpesa', 'bank_transfer', 'manual'],
      required: true,
    },
    paymentProvider: {
      name: String,
      transactionId: String,
      receiptUrl: String,
      receiptNumber: String,
    },
    description: String,
    invoiceUrl: String,
    refundDetails: {
      refundedAt: Date,
      refundAmount: Number,
      reason: String,
      refundTransactionId: String,
    },
    mpesaDetails: {
      merchantRequestId: String,
      checkoutRequestId: String,
      resultCode: Number,
      resultDesc: String,
      mpesaReceiptNumber: String,
      phoneNumber: String,
      transactionDate: Date,
    },
    billingDetails: {
      name: String,
      email: String,
      address: {
        street: String,
        city: String,
        state: String,
        country: String,
        zipCode: String,
      },
    },
    metadata: {
      type: Map,
      of: mongoose.Schema.Types.Mixed,
    },
  },
  {
    timestamps: true,
  }
);

transactionSchema.index({ organizationId: 1, createdAt: -1 });
transactionSchema.index({ status: 1 });
transactionSchema.index({ invoiceNumber: 1 }, { sparse: true });
transactionSchema.index({ 'mpesaDetails.checkoutRequestId': 1 }, { sparse: true });

module.exports = mongoose.model('Transaction', transactionSchema);