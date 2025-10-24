import express from 'express';
import Sale from '../models/Sale.js';
import Product from '../models/Product.js';
import { auth } from '../middleware/auth.js';

const router = express.Router();

// Get all sales
router.get('/', auth, async (req, res) => {
  try {
    const sales = await Sale.find()
      .populate('customer', 'name email phone')
      .populate('cashier', 'name email')
      .populate('items.product', 'name price')
      .sort({ createdAt: -1 });
    res.json(sales);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

// Get sale by ID
router.get('/:id', auth, async (req, res) => {
  try {
    const sale = await Sale.findById(req.params.id)
      .populate('customer', 'name email phone address')
      .populate('cashier', 'name email')
      .populate('items.product', 'name price barcode');
    
    if (!sale) {
      return res.status(404).json({ message: 'Sale not found' });
    }
    res.json(sale);
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

// Create new sale
router.post('/', auth, async (req, res) => {
  try {
    const { items, customer, discount, discountType, paymentMethod } = req.body;

    if (!Array.isArray(items) || items.length === 0) {
      return res.status(400).json({ message: 'Items are required' });
    }

    // Calculate totals with item-level discounts first
    let preDiscountSubtotal = 0; // sum before item-level discounts
    let itemsNetSubtotal = 0; // sum after item-level discounts

    const normalizedItems = [];

    for (const item of items) {
      const product = await Product.findById(item.product);
      if (!product) {
        return res.status(404).json({ message: `Product ${item.product} not found` });
      }

      const requestedQuantity = Number(item.quantity) || 0;
      if (requestedQuantity <= 0) {
        return res.status(400).json({ message: `Invalid quantity for ${product.name}` });
      }

      if (product.stock < requestedQuantity) {
        return res.status(400).json({
          message: `Insufficient stock for ${product.name}. Available: ${product.stock}`
        });
      }

      // Update product stock
      product.stock -= requestedQuantity;
      await product.save();

      const unitPrice = Number(item.price ?? product.price);
      const lineSubtotal = unitPrice * requestedQuantity;
      preDiscountSubtotal += lineSubtotal;

      const itemDiscountValue = Math.max(0, Number(item.discount) || 0);
      const itemDiscountType = (item.discountType === 'percent' || item.discountType === 'amount')
        ? item.discountType
        : 'amount';

      const maxPercent = 100;
      const lineDiscountAmount = itemDiscountType === 'percent'
        ? Math.max(0, Math.min(maxPercent, itemDiscountValue)) / 100 * lineSubtotal
        : Math.min(itemDiscountValue, lineSubtotal);

      const lineNet = Math.max(0, lineSubtotal - lineDiscountAmount);
      itemsNetSubtotal += lineNet;

      normalizedItems.push({
        product: product._id,
        quantity: requestedQuantity,
        price: unitPrice,
        discount: itemDiscountValue,
        discountType: itemDiscountType
      });
    }

    // Apply sale-level discount on top of item-discounted subtotal
    const saleDiscountValue = Math.max(0, Number(discount) || 0);
    const saleDiscountType = (discountType === 'percent' || discountType === 'amount')
      ? discountType
      : 'amount';
    const saleDiscountAmount = saleDiscountType === 'percent'
      ? Math.max(0, Math.min(100, saleDiscountValue)) / 100 * itemsNetSubtotal
      : Math.min(saleDiscountValue, itemsNetSubtotal);

    const subtotal = Number(itemsNetSubtotal.toFixed(2));
    const total = Number(Math.max(0, itemsNetSubtotal - saleDiscountAmount).toFixed(2));

    const sale = new Sale({
      items: normalizedItems,
      customer: customer || undefined,
      subtotal,
      discount: saleDiscountValue,
      discountType: saleDiscountType,
      total,
      paymentMethod: paymentMethod || 'cash',
      cashier: req.user._id
    });

    await sale.save();

    // Populate the sale for response
    const populatedSale = await Sale.findById(sale._id)
      .populate('customer', 'name email phone')
      .populate('cashier', 'name email')
      .populate('items.product', 'name price');

    res.status(201).json(populatedSale);
  } catch (error) {
    console.error('Sale creation error:', error);
    res.status(400).json({ message: error.message });
  }
});

// Refund sale
router.post('/:id/refund', auth, async (req, res) => {
  try {
    const sale = await Sale.findById(req.params.id);
    
    if (!sale) {
      return res.status(404).json({ message: 'Sale not found' });
    }
    
    if (sale.status === 'refunded') {
      return res.status(400).json({ message: 'Sale already refunded' });
    }
    
    // Restore product stock
    for (const item of sale.items) {
      const product = await Product.findById(item.product);
      if (product) {
        product.stock += item.quantity;
        await product.save();
      }
    }
    
    // Update sale status
    sale.status = 'refunded';
    await sale.save();
    
    res.json({ message: 'Sale refunded successfully', sale });
  } catch (error) {
    res.status(500).json({ message: 'Server error' });
  }
});

export default router;