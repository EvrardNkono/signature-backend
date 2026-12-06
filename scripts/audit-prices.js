// scripts/audit-prices.js
// Liste les commandes dont un prix enregistré est DIFFÉRENT du prix actuel du menu
// (utile pour retrouver les paiements falsifiés avant le correctif).
// Usage :  node scripts/audit-prices.js            (lit MONGO_URI dans .env)
require('dotenv').config();
const mongoose = require('mongoose');
const Menu = require('../models/Menu');
const { Order } = require('../routes/orderRoutes');

(async () => {
  await mongoose.connect(process.env.MONGO_URI || process.env.MONGODB_URI);
  const menus = new Map((await Menu.find().lean()).map((m) => [String(m._id), m]));
  const orders = await Order.find().sort({ createdAt: -1 }).lean();
  let found = 0;
  for (const o of orders) {
    for (const it of o.items || []) {
      const m = menus.get(String(it.productId));
      if (m && Math.abs(Number(it.price) - m.price) > 0.001) {
        found++;
        console.log(`${new Date(o.createdAt).toISOString()} | ${o._id} | ${o.customer?.name} | ${o.customer?.email || o.customer?.phone || ''} | ${it.name}: payé ${it.price} € au lieu de ${m.price} € (x${it.quantity})`);
      }
    }
  }
  console.log(found ? `\n${found} ligne(s) suspecte(s).` : 'Aucune différence trouvée. (Un changement de prix du menu depuis la commande peut aussi expliquer un écart.)');
  await mongoose.disconnect();
})();
