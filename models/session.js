const mongoose = require("mongoose");

const sessionSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true, index: true },
    expiresAt: { type: Date, required: true, index: true, expires: 0 },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.Session || mongoose.model("Session", sessionSchema);
