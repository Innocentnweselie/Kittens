const mongoose = require("mongoose");

const accessRequestSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    request: { type: String, required: true, trim: true },
    owner: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    requestedRole: { type: String, required: true, trim: true },
    primaryScope: { type: String, required: true, trim: true },
    accessStatus: { type: String, required: true, trim: true },
    publishingRights: { type: String, required: true, trim: true },
    applicationVisibility: { type: String, required: true, trim: true },
    approvalNotes: { type: String, default: "", trim: true },
    status: { type: String, required: true, trim: true },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.AccessRequest || mongoose.model("AccessRequest", accessRequestSchema);
