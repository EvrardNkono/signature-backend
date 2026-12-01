const mongoose = require('mongoose');

const CategorySchema = new mongoose.Schema({
  name: {
    type: String,
    required: [true, "Le nom de la catégorie est obligatoire"],
    unique: true, 
    trim: true
  },
  univers: {
    type: String,
    enum: ['Cuisine', 'Boissons'],
    required: [true, "L'univers est obligatoire (Cuisine ou Boissons)"]
  },
  // --- AJOUTE CES LIGNES ---
  active: {
    type: Boolean,
    default: true // Par défaut, une nouvelle catégorie est visible
  },
  // -------------------------
  // Rang d'affichage choisi par l'administrateur (1 = en premier). null = pas de rang (ancien classement auto côté site)
  order: {
    type: Number,
    default: null,
    min: [1, "Le rang doit être supérieur ou égal à 1"]
  },
  createdAt: {
    type: Date,
    default: Date.now
  }
});

module.exports = mongoose.model('Category', CategorySchema);