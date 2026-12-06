// controllers/paymentController.js
const stripe = require('stripe')(process.env.STRIPE_SECRET_KEY);
const { Order } = require('../routes/orderRoutes');
const { depositCents, stripeLinesFromOrder } = require('../services/pricing');

// ✅ Au lieu de import, utilise require (CommonJS) ou supprime-le
// const fetch = require('node-fetch'); ← SUPPRIME complètement

// ⚠️ Node.js 18+ a fetch natif, pas besoin d'importer quoi que ce soit

// ==================== CREATE CHECKOUT SESSION ====================
exports.createCheckoutSession = async (req, res) => {
    try {
        // 🔒 SÉCURITÉ PRIX : on ne lit RIEN du corps de la requête sauf l'orderId.
        // Les montants viennent de la commande enregistrée (recalculée depuis la BDD).
        const { orderId } = req.body;
        if (!orderId || !/^[a-f\d]{24}$/i.test(String(orderId))) {
            return res.status(400).json({ message: "Commande invalide" });
        }

        const order = await Order.findById(orderId);
        if (!order) return res.status(404).json({ message: "Commande introuvable" });
        if (order.status !== 'pending_payment' || order.details?.paymentStatus !== 'pending_stripe') {
            return res.status(409).json({ message: "Cette commande n'est pas en attente de paiement" });
        }

        const frontendUrl = process.env.NODE_ENV === 'production'
            ? process.env.FRONTEND_URL || "https://restaurantsignature.fr"
            : "http://localhost:5173";

        const line_items = stripeLinesFromOrder(order).map(l => ({
            price_data: {
                currency: 'eur',
                unit_amount: l.cents,
                product_data: {
                    name: l.name,
                    ...(l.description ? { description: l.description } : {}),
                },
            },
            quantity: 1,
        }));

        const session = await stripe.checkout.sessions.create({
            payment_method_types: ['card'],
            line_items,
            mode: 'payment',
            metadata: { orderId: String(order._id), expectedCents: String(depositCents(order)) },
            success_url: `${frontendUrl}/order-success?session_id={CHECKOUT_SESSION_ID}&orderId=${order._id}`,
            cancel_url: `${frontendUrl}/panier?canceled=true`,
        });

        res.status(200).json({ url: session.url });
    } catch (error) {
        console.error("Stripe Error:", error);
        res.status(500).json({ 
            message: "Erreur lors de la création de la session de paiement"
        });
    }
};

// ==================== WEBHOOK STRIPE ====================
exports.handleWebhook = async (req, res) => {
    const sig = req.headers['stripe-signature'];
    const webhookSecret = process.env.STRIPE_WEBHOOK_SECRET;
    
    if (!webhookSecret) {
        console.error('❌ STRIPE_WEBHOOK_SECRET non configuré');
        return res.status(500).send('Webhook secret manquant');
    }
    
    let event;

    try {
        event = stripe.webhooks.constructEvent(req.body, sig, webhookSecret);
    } catch (err) {
        console.log(`⚠️ Erreur webhook: ${err.message}`);
        return res.status(400).send(`Webhook Error: ${err.message}`);
    }

    if (event.type === 'checkout.session.completed') {
        const session = event.data.object;
        const orderId = session.metadata.orderId;
        
        console.log(`✅ Paiement réussi pour la commande ${orderId}`);

        // 🔒 Dernier garde-fou : le montant réellement encaissé doit égaler celui attendu.
        const existing = await Order.findById(orderId);
        if (!existing) return res.json({ received: true });
        if (session.amount_total !== depositCents(existing)) {
            console.error(`🚨 Montant Stripe (${session.amount_total}) ≠ attendu (${depositCents(existing)}) pour ${orderId} — commande NON validée`);
            await Order.findByIdAndUpdate(orderId, { "details.paymentStatus": "pending_stripe", status: "pending_payment" });
            return res.json({ received: true });
        }

        try {
            const order = await Order.findByIdAndUpdate(orderId, { 
                status: "pending",
                "details.paymentStatus": "paid"
            }, { new: true });
            
            if (!order) {
                console.log(`⚠️ Commande ${orderId} non trouvée`);
                return res.json({ received: true });
            }
            
            console.log(`📦 Commande ${orderId} mise à jour`);
            
            const isLocal = process.env.NODE_ENV !== 'production';
            const BASE_API = isLocal ? "http://localhost:5000/api" : "https://signature-backend-alpha.vercel.app/api";
            
            let modeText = "Sur place";
            if (order.mode === "delivery") modeText = "Livraison";
            else if (order.mode === "booking") modeText = "Réservation";
            
            const notificationData = {
                orderId: orderId,
                customerName: order.customer?.name || "Client",
                total: order.total,
                itemsCount: order.items?.length || 0,
                mode: modeText,
                tableNumber: order.details?.tableNumber || null,
                paymentMethod: "Stripe (carte)"
            };
            
            console.log(`📨 Envoi notification admin`);
            
            // ✅ fetch natif (Node.js 18+)
            const response = await fetch(`${BASE_API}/notifications/new-order`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(notificationData)
            });
            
            if (response.ok) {
                console.log(`✅ Notification admin envoyée`);
            } else {
                console.log(`⚠️ Échec envoi notification: ${response.status}`);
            }
            
        } catch (error) {
            console.error(`❌ Erreur traitement commande ${orderId}:`, error);
        }
    }

    res.json({ received: true });
};