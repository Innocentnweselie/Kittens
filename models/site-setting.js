const mongoose = require("mongoose");

const siteSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, index: true },
    currentCapacityPercent: { type: Number, default: 0 },
    platformHealthPercent: { type: Number, default: 0 },
    adminHealthPercent: { type: Number, default: 0 },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.SiteSetting || mongoose.model("SiteSetting", siteSettingSchema);
