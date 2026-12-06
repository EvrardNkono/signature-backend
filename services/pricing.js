// services/pricing.js
// ─────────────────────────────────────────────────────────────
//  SOURCE UNIQUE DE VÉRITÉ POUR LES PRIX.
//  Le navigateur n'envoie que "quoi" (id produit, quantité, accompagnement,
//  ids des suppléments). Tous les montants sont recalculés ici depuis MongoDB.
//  Ne JAMAIS utiliser un prix venant du client.
// ─────────────────────────────────────────────────────────────
const mongoose = require('mongoose');
const Menu = require('../models/Menu');
const Supplement = require('../models/Supplement');

const toCents = (euros) => Math.round(Number(euros) * 100);

class PricingError extends Error {
  constructor(message) {
    super(message);
    this.name = 'PricingError';
    this.status = 400;
  }
}

const isId = (v) => mongoose.Types.ObjectId.isValid(String(v || ''));

/**
 * Recalcule les lignes d'une commande à partir de la base de données.
 * @param {Array} clientItems  items envoyés par le navigateur (prix ignorés)
 * @returns {{ items: Array, totalCents: number }}
 */
async function priceItems(clientItems) {
  if (!Array.isArray(clientItems) || clientItems.length === 0) {
    throw new PricingError('Le panier est vide');
  }
  if (clientItems.length > 100) throw new PricingError('Panier trop volumineux');

  // 1. Charger les plats
  const productIds = [...new Set(clientItems.map((i) => String(i.productId || i.id || '')))];
  if (productIds.some((id) => !isId(id))) throw new PricingError('Produit invalide dans le panier');
  const menus = await Menu.find({ _id: { $in: productIds } }).lean();
  const menuById = new Map(menus.map((m) => [String(m._id), m]));

  // 2. Charger les suppléments
  const suppIds = new Set();
  clientItems.forEach((i) =>
    (Array.isArray(i.supplements) ? i.supplements : []).forEach((s) => {
      if (s && isId(s.id || s._id)) suppIds.add(String(s.id || s._id));
    })
  );
  const supps = suppIds.size ? await Supplement.find({ _id: { $in: [...suppIds] } }).lean() : [];
  const suppById = new Map(supps.map((s) => [String(s._id), s]));

  // 3. Prix de chaque ligne (avant offre)
  const lines = clientItems.map((raw) => {
    const pid = String(raw.productId || raw.id);
    const menu = menuById.get(pid);
    if (!menu) throw new PricingError('Un produit du panier est introuvable');
    if (menu.isAvailable === false) throw new PricingError(`« ${menu.name} » n'est plus disponible`);

    const quantity = Math.floor(Number(raw.quantity) || 1);
    if (quantity < 1 || quantity > 50) throw new PricingError('Quantité invalide');

    const supplements = (Array.isArray(raw.supplements) ? raw.supplements : []).map((s) => {
      const dbSupp = suppById.get(String(s && (s.id || s._id)));
      if (!dbSupp || dbSupp.active === false) throw new PricingError('Un supplément est introuvable');
      return { id: String(dbSupp._id), name: dbSupp.name, price: dbSupp.price, status: s.status || 'pending' };
    });

    const unitCents = toCents(menu.price);
    const suppCentsPerUnit = supplements.reduce((a, s) => a + toCents(s.price), 0);

    return {
      pid,
      menu,
      quantity,
      unitCents,
      baseCents: (unitCents + suppCentsPerUnit) * quantity, // plat + suppléments, sans offre
      supplements,
      raw,
    };
  });

  // 4. Offres de lot (ex: 3 pour 5 €) — calculées par produit, comme dans le panier
  const groups = new Map();
  lines.forEach((l) => {
    const g = groups.get(l.pid) || { qty: 0, lines: [], menu: l.menu, unitCents: l.unitCents };
    g.qty += l.quantity;
    g.lines.push(l);
    groups.set(l.pid, g);
  });

  groups.forEach((g) => {
    const offer = g.menu.offer;
    if (offer && offer.enabled && offer.requiredQuantity > 0 && g.qty >= offer.requiredQuantity) {
      const lots = Math.floor(g.qty / offer.requiredQuantity);
      const rest = g.qty % offer.requiredQuantity;
      const normal = g.qty * g.unitCents;
      const withOffer = lots * toCents(offer.offerPrice) + rest * g.unitCents;
      let discount = Math.max(0, normal - withOffer);
      // On impute la remise sur les lignes du produit (sans jamais passer sous 0)
      g.lines.forEach((l) => {
        const cut = Math.min(discount, l.baseCents);
        l.lineCents = l.baseCents - cut;
        discount -= cut;
      });
    } else {
      g.lines.forEach((l) => (l.lineCents = l.baseCents));
    }
  });

  const items = lines.map((l) => ({
    productId: l.pid,
    name: l.menu.name,
    price: l.unitCents / 100, // prix unitaire DB
    quantity: l.quantity,
    chosenAccompaniment: String(l.raw.chosenAccompaniment || 'Aucun').slice(0, 80),
    supplements: l.supplements,
    type: l.raw.type || 'Signature',
    lineTotal: l.lineCents / 100, // total de la ligne, offre incluse
  }));

  const totalCents = lines.reduce((a, l) => a + l.lineCents, 0);
  return { items, totalCents };
}

/**
 * Montant à encaisser par Stripe pour une commande déjà enregistrée.
 * (acompte de 50 % pour une réservation, sinon 100 %)
 */
function depositCents(order) {
  const totalCents = toCents(order.total);
  return order.mode === 'booking' ? Math.round(totalCents / 2) : totalCents;
}

/**
 * Lignes Stripe (en centimes) construites depuis la commande enregistrée.
 * La somme des lignes == depositCents(order), au centime près.
 */
function stripeLinesFromOrder(order) {
  const target = depositCents(order);
  const full = order.items.map((it) => toCents(it.lineTotal));
  const fullSum = full.reduce((a, b) => a + b, 0);

  const lines = order.items.map((it, i) => ({
    name: it.name,
    description:
      it.chosenAccompaniment && it.chosenAccompaniment !== 'Aucun' ? `Acc: ${it.chosenAccompaniment}` : undefined,
    cents: fullSum > 0 ? Math.floor((full[i] * target) / fullSum) : 0,
  }));
  // Rattrape l'éventuel centime perdu à l'arrondi
  let diff = target - lines.reduce((a, l) => a + l.cents, 0);
  for (let i = 0; diff > 0 && lines.length; i = (i + 1) % lines.length, diff--) lines[i].cents += 1;
  return lines.filter((l) => l.cents > 0);
}

module.exports = { priceItems, depositCents, stripeLinesFromOrder, toCents, PricingError };
