const mongoose = require("mongoose");

const messageSchema = new mongoose.Schema(
  {
    id: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    category: { type: String, required: true, trim: true },
    message: { type: String, required: true, trim: true },
    status: { type: String, required: true, trim: true, default: "New" },
  },
  {
    timestamps: true,
    versionKey: false,
  },
);

module.exports = mongoose.models.Message || mongoose.model("Message", messageSchema);
