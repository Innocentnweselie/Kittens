const mongoose = require("mongoose");

const kittenSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    slug: { type: String, required: true, unique: true, trim: true, index: true },
    name: { type: String, required: true, trim: true },
    status: { type: String, required: true, trim: true },
    age: { type: String, required: true, trim: true },
    coat: { type: String, required: true, trim: true },
    energyLevel: { type: String, required: true, trim: true },
    homeFit: { type: String, required: true, trim: true },
    shortDescription: { type: String, required: true, trim: true },
    temperament: { type: String, required: true, trim: true },
    feedingRoutine: { type: String, default: "", trim: true },
    healthNotes: { type: String, default: "", trim: true },
    images: { type: [String], default: [] },
    featuredImage: { type: String, default: "" },
    profilePage: { type: String, default: "/pages/kittens.html" },
    dailyRhythm: { type: [String], default: [] },
    idealHome: { type: [String], default: [] },
    featuredOnHome: { type: Boolean, default: false },
    applicationPriority: { type: String, default: "Normal", trim: true },
    profileReady: { type: String, default: "", trim: true },
    published: { type: Boolean, default: true },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.Kitten || mongoose.model("Kitten", kittenSchema);
