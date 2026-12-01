const express = require('express');
const router = express.Router();
const Notice = require('../models/Notice');

const EMPTY = { active: false, title: "", message: "" };

// @route   GET /api/notice
// @desc    Message d'information (lu par le site et par l'admin)
router.get('/', async (req, res) => {
  try {
    const n = await Notice.findOne({ key: "main" });
    res.json({ success: true, data: n || EMPTY });
  } catch (err) {
    console.error("Erreur GET Notice:", err);
    res.status(500).json({ success: false, error: "Erreur serveur" });
  }
});

// @route   PUT /api/notice
// @desc    Activer/désactiver et écrire le message (Admin)
router.put('/', async (req, res) => {
  try {
    const { active, title, message } = req.body;
    if (typeof active !== "boolean") {
      return res.status(400).json({ success: false, error: "Le champ 'active' est requis (true/false)" });
    }
    if (active && !String(message || "").trim()) {
      return res.status(400).json({ success: false, error: "Le texte du message est requis pour l'activer" });
    }
    const n = await Notice.findOneAndUpdate(
      { key: "main" },
      { active, title: title || "", message: message || "", updatedAt: Date.now() },
      { upsert: true, new: true, setDefaultsOnInsert: true, runValidators: true }
    );
    res.json({ success: true, data: n });
  } catch (err) {
    console.error("Erreur PUT Notice:", err);
    res.status(400).json({ success: false, error: err.message });
  }
});

module.exports = router;
