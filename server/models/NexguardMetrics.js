const mongoose = require('mongoose');

const nexguardMetricsSchema = new mongoose.Schema(
  {
    _id: {
      type: String,
      default: 'global',
    },
    allowed: {
      type: Number,
      default: 0,
      min: 0,
    },
    blocked: {
      type: Number,
      default: 0,
      min: 0,
    },
  },
  {
    timestamps: true,
  }
);

module.exports = mongoose.model('NexguardMetrics', nexguardMetricsSchema);
