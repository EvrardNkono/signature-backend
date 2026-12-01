const mongoose = require('mongoose');

// Message d'information affiché aux clients (un seul document : "main")
const NoticeSchema = new mongoose.Schema({
  key:     { type: String, default: "main", unique: true },
  active:  { type: Boolean, default: false },
  title:   { type: String, default: "", trim: true, maxlength: 80 },
  message: { type: String, default: "", trim: true, maxlength: 1200 },
  updatedAt: { type: Date, default: Date.now }
});

module.exports = mongoose.model('Notice', NoticeSchema);
