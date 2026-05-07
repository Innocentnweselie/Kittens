const mongoose = require("mongoose");

const applicationSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    userId: { type: String, default: null, index: true },
    applicantName: { type: String, required: true, trim: true },
    firstName: { type: String, required: true, trim: true },
    lastName: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    phone: { type: String, default: "", trim: true },
    kittenSlug: { type: String, required: true, trim: true, index: true },
    kittenName: { type: String, required: true, trim: true },
    housingType: { type: String, required: true, trim: true },
    homeRoutine: { type: String, required: true, trim: true },
    petExperience: { type: String, required: true, trim: true },
    status: { type: String, required: true, trim: true },
    reviewStatus: { type: String, required: true, trim: true },
    nextStep: { type: String, required: true, trim: true },
    progress: { type: Number, default: 0 },
    submittedAt: { type: Date, default: Date.now },
    meetupDate: { type: String, default: null },
    meetupTime: { type: String, default: null },
    advisor: { type: String, default: null },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.Application || mongoose.model("Application", applicationSchema);
