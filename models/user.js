const mongoose = require("mongoose");

const userSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    role: { type: String, required: true, enum: ["user", "admin", "super-admin"] },
    passwordHash: { type: String, required: true },
    savedKittenSlugs: { type: [String], default: [] },
    prepChecklist: { type: [String], default: [] },
    profileCompletion: { type: Number, default: 0 },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.User || mongoose.model("User", userSchema);
