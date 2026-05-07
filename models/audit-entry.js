const mongoose = require("mongoose");

const auditEntrySchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    timeLabel: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.AuditEntry || mongoose.model("AuditEntry", auditEntrySchema);
