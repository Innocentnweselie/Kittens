const mongoose = require("mongoose");

const staffMemberSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    roleType: { type: String, required: true, trim: true },
    primaryScope: { type: String, required: true, trim: true },
    accessStatus: { type: String, required: true, trim: true },
    publishingRights: { type: String, required: true, trim: true },
    applicationVisibility: { type: String, required: true, trim: true },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.StaffMember || mongoose.model("StaffMember", staffMemberSchema);
