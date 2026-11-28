const mongoose = require('mongoose');

const senderSchema = new mongoose.Schema(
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
      required: true,
    },

    // Contact email. For email-channel senders this is also the From
    // address; for SMS-channel senders it is the contact/billing email.
    email: {
      type: String,
      required: [true, 'Sender email is required'],
      lowercase: true,
      trim: true,
    },
    name: {
      type: String,
      required: [true, 'Sender name is required'],
      trim: true,
      maxlength: 100,
    },
    domain: String,

    isVerified: {
      type: Boolean,
      default: false,
    },
    verifiedAt: Date,
    verifiedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AdminUser',
    },

    reviewStatus: {
      type: String,
      enum: ['pending', 'approved', 'rejected'],
      default: 'pending',
      index: true,
    },
    reviewSubmittedAt: {
      type: Date,
      default: Date.now,
    },
    rejectionReason: String,
    rejectedAt: Date,
    rejectedBy: {
      type: mongoose.Schema.Types.ObjectId,
      ref: 'AdminUser',
    },

    isActive: {
      type: Boolean,
      default: true,
    },
    isDefault: {
      type: Boolean,
      default: false,
    },

    // A sender is one application for exactly one channel.
    // Email and SMS are separate applications with separate lifecycles.
    channels: {
      type: [String],
      enum: ['email', 'sms'],
      default: ['email'],
      validate: {
        validator: (v) => Array.isArray(v) && v.length === 1,
        message: 'A sender must have exactly one channel (email or sms)',
      },
    },

    atRegistered: {
      type: Date,
      default: null,
    },

    // ── SMS application fields ──────────────────────────────────────
    // The alphanumeric Sender ID being registered with the provider.
    senderId: {
      type: String,
      trim: true,
      uppercase: true,
      maxlength: 11,
    },

    // Snapshot of the fee quoted at application time. Never read the
    // current price from config when rendering history — use this.
    applicationFee: {
      type: Number,
      min: 0,
    },
    feeCurrency: {
      type: String,
      uppercase: true,
      trim: true,
      default: 'KES',
    },
    paymentStatus: {
      type: String,
      enum: ['not_required', 'pending', 'paid', 'waived', 'refunded'],
      default: 'not_required',
      index: true,
    },
    costAcknowledgedAt: Date,

    replyTo: String,
    signature: String,
  },
  {
    timestamps: true,
  }
);

// ── Indexes ─────────────────────────────────────────────────────────

// Email senders: one address per organization.
// Channel-scoped so an SMS sender (which uses email only as contact info)
// can share the same address.
senderSchema.index(
  { organizationId: 1, email: 1 },
  {
    unique: true,
    partialFilterExpression: { channels: 'email' },
  }
);

// SMS senders: Sender ID is globally unique (belongs to one org).
senderSchema.index(
  { senderId: 1 },
  {
    unique: true,
    partialFilterExpression: { senderId: { $type: 'string' } },
  }
);

senderSchema.index({ isVerified: 1 });
senderSchema.index({ reviewStatus: 1, reviewSubmittedAt: -1 });
senderSchema.index({ paymentStatus: 1 });

// ── Channel-consistency guard ───────────────────────────────────────
// Enforces invariants for SMS applications. Guarded by isNew so legacy
// SMS docs (created before this schema) can still be saved — e.g. an
// admin approving an old sender. Remove the isNew guard after backfill.
senderSchema.pre('validate', function (next) {
  const hasSms =
    Array.isArray(this.channels) && this.channels.includes('sms');

  if (hasSms) {
    if (this.isNew) {
      if (!this.senderId) {
        return next(new Error('senderId is required for SMS senders'));
      }
      if (this.applicationFee == null) {
        return next(
          new Error('applicationFee snapshot is required for SMS senders')
        );
      }
      if (!this.costAcknowledgedAt) {
        return next(
          new Error('costAcknowledgedAt is required for SMS senders')
        );
      }
    }
    if (!this.paymentStatus || this.paymentStatus === 'not_required') {
      this.paymentStatus = 'pending';
    }
  } else {
    this.paymentStatus = 'not_required';
    this.senderId = undefined;
    this.applicationFee = undefined;
    this.costAcknowledgedAt = undefined;
  }

  next();
});

module.exports = mongoose.model('Sender', senderSchema);