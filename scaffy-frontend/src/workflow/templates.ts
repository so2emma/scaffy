import type { NodeConfig, NodeKind, WFEdge, WFNode, Workflow } from './model';
import { getNodeDef } from './nodeDefs';
import { layoutNodes } from './graph';

/** Entity definition a template needs. Missing entities/fields are added to the ERD when the template is used. */
export interface TemplateAttribute {
  name: string;
  type: string;
  primaryKey?: boolean;
  nullable?: boolean;
  unique?: boolean;
  enumValues?: string[];
}
export interface TemplateEntity {
  name: string;
  tableName: string;
  attributes: TemplateAttribute[];
}

export interface WorkflowTemplate {
  id: string;
  name: string;
  category: string;
  description: string;
  highlights: string[];
  entities: TemplateEntity[];
  build: () => Workflow;
}

// ───────────────────────── Tiny builder DSL ─────────────────────────

class Flow {
  nodes: WFNode[] = [];
  edges: WFEdge[] = [];
  private n = 0;

  step(kind: NodeKind, title: string, config: Partial<NodeConfig> = {}): string {
    const id = `t${++this.n}`;
    this.nodes.push({
      id,
      type: 'wf',
      position: { x: 0, y: 0 },
      data: { kind, title, config: { ...getNodeDef(kind).defaults(), ...config } },
      ...(kind.startsWith('trigger.') ? { deletable: false } : {}),
    });
    return id;
  }

  link(from: string, to: string, handle = 'next') {
    this.edges.push({ id: `${from}-${handle}-${to}`, source: from, sourceHandle: handle, target: to, type: 'wf' });
    return this;
  }

  chain(...ids: string[]) {
    for (let i = 0; i < ids.length - 1; i++) this.link(ids[i], ids[i + 1]);
    return this;
  }

  done(name: string, description: string): Workflow {
    const now = new Date().toISOString();
    return { id: 'template', name, description, enabled: true, nodes: layoutNodes(this.nodes, this.edges), edges: this.edges, createdAt: now, updatedAt: now };
  }
}

// ───────────────────────── Shared entities ─────────────────────────

const id = (): TemplateAttribute => ({ name: 'id', type: 'Long', primaryKey: true, nullable: false, unique: true });

const PRODUCT: TemplateEntity = {
  name: 'Product',
  tableName: 'products',
  attributes: [id(), { name: 'name', type: 'String', nullable: false }, { name: 'price', type: 'BigDecimal', nullable: false }, { name: 'stock', type: 'Integer', nullable: false }],
};

const ORDER: TemplateEntity = {
  name: 'PurchaseOrder',
  tableName: 'purchase_orders',
  attributes: [
    id(),
    { name: 'customerEmail', type: 'String', nullable: false },
    { name: 'productId', type: 'Long', nullable: false },
    { name: 'quantity', type: 'Integer', nullable: false },
    { name: 'totalAmount', type: 'BigDecimal', nullable: false },
    { name: 'status', type: 'Enum', nullable: false, enumValues: ['PENDING', 'PAID', 'SHIPPED', 'CANCELLED'] },
    { name: 'paymentRef', type: 'String' },
    { name: 'createdAt', type: 'LocalDateTime', nullable: false },
  ],
};

const CUSTOMER: TemplateEntity = {
  name: 'Customer',
  tableName: 'customers',
  attributes: [
    id(),
    { name: 'email', type: 'String', nullable: false, unique: true },
    { name: 'firstName', type: 'String', nullable: false },
    { name: 'inviteCode', type: 'String', unique: true },
    { name: 'referralCode', type: 'String' },
    { name: 'credits', type: 'Integer', nullable: false },
    { name: 'onboardingStatus', type: 'Enum', enumValues: ['NEW', 'WELCOMED'] },
  ],
};

const REPORT: TemplateEntity = {
  name: 'SalesReport',
  tableName: 'sales_reports',
  attributes: [id(), { name: 'reportDate', type: 'LocalDate', nullable: false }, { name: 'orderCount', type: 'Integer', nullable: false }, { name: 'revenue', type: 'BigDecimal', nullable: false }, { name: 'averageOrder', type: 'BigDecimal' }],
};

// ───────────────────────── Templates ─────────────────────────

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'place-order',
    name: 'Place order with payment',
    category: 'E-commerce',
    description: 'API endpoint that checks stock, creates the order, reserves inventory, charges a payment provider and confirms by email. Any failure rolls everything back.',
    highlights: ['API trigger', 'Stock check branch', 'HTTP payment call', 'Rollback on failure'],
    entities: [PRODUCT, ORDER],
    build: () => {
      const f = new Flow();
      const t = f.step('trigger.manual', 'POST /api/workflows/place-order', { path: 'place-order' });
      const find = f.step('data.find', 'Load product', { entity: 'Product', mode: 'byId', id: '{{input.productId}}', output: 'product' });
      const check = f.step('logic.if', 'Product exists and in stock?', {
        match: 'all',
        conditions: [
          { left: '{{product}}', op: 'isNotNull', right: '' },
          { left: '{{product.stock}}', op: 'gte', right: '{{input.quantity}}' },
        ],
      });
      const outOfStock = f.step('control.stop', 'Reject: out of stock', { outcome: 'error', message: 'Product {{input.productId}} is unavailable or has fewer than {{input.quantity}} in stock' });
      const total = f.step('logic.math', 'Order total', { left: '{{product.price}}', op: '*', right: '{{input.quantity}}', output: 'total' });
      const create = f.step('data.create', 'Create order', {
        entity: 'PurchaseOrder',
        output: 'order',
        fields: [
          { name: 'customerEmail', value: '{{input.customerEmail}}' },
          { name: 'productId', value: '{{product.id}}' },
          { name: 'quantity', value: '{{input.quantity}}' },
          { name: 'totalAmount', value: '{{total}}' },
          { name: 'status', value: 'PENDING' },
          { name: 'createdAt', value: '{{now}}' },
        ],
      });
      const newStock = f.step('logic.math', 'Remaining stock', { left: '{{product.stock}}', op: '-', right: '{{input.quantity}}', output: 'remaining' });
      const reserve = f.step('data.update', 'Reserve stock', { entity: 'Product', target: '{{product}}', fields: [{ name: 'stock', value: '{{remaining}}' }] });
      const charge = f.step('http.request', 'Charge payment', {
        method: 'POST',
        url: 'https://payments.example.com/v1/charges',
        headers: [{ name: 'Authorization', value: 'Bearer YOUR_API_KEY' }],
        body: '{\n  "amount": {{total}},\n  "reference": {{order.id}},\n  "email": {{input.customerEmail}}\n}',
        output: 'payment',
      });
      const declined = f.step('control.stop', 'Payment declined', { outcome: 'error', message: 'Payment failed with status {{payment.status}}' });
      const paid = f.step('data.update', 'Mark order paid', {
        entity: 'PurchaseOrder',
        target: '{{order}}',
        fields: [
          { name: 'status', value: 'PAID' },
          { name: 'paymentRef', value: '{{payment.body.id}}' },
        ],
      });
      const mail = f.step('notify.email', 'Order confirmation', {
        to: '{{input.customerEmail}}',
        subject: 'Order #{{order.id}} confirmed',
        body: 'Thanks for your order of {{input.quantity}} × {{product.name}}.\nTotal charged: {{total}}',
      });
      const ok = f.step('control.stop', 'Return order', { outcome: 'success', message: 'Order {{order.id}} placed', result: '{{order}}' });
      f.chain(t, find, check);
      f.link(check, total, 'true').link(check, outOfStock, 'false');
      f.chain(total, create, newStock, reserve, charge);
      f.link(charge, paid, 'ok').link(charge, declined, 'failed');
      f.chain(paid, mail, ok);
      return f.done('Place order with payment', 'Checks stock, creates the order, charges the customer and confirms by email.');
    },
  },
  {
    id: 'customer-onboarding',
    name: 'Customer onboarding & referral bonus',
    category: 'Customers',
    description: 'When a customer signs up: send a welcome email, mark them as welcomed, and if they used an invite code, give the referring customer 10 credits and notify them.',
    highlights: ['Record-created trigger', 'Nested conditions', 'Lookup by field', 'Update another record'],
    entities: [CUSTOMER],
    build: () => {
      const f = new Flow();
      const t = f.step('trigger.entity', 'Customer signed up', { entity: 'Customer', event: 'created' });
      const welcome = f.step('notify.email', 'Welcome email', {
        to: '{{record.email}}',
        subject: 'Welcome aboard, {{record.firstName}}!',
        body: 'Hi {{record.firstName}},\n\nThanks for joining. Your invite code is {{record.inviteCode}}: share it to earn credits.',
      });
      const mark = f.step('data.update', 'Mark as welcomed', { entity: 'Customer', target: '{{record}}', fields: [{ name: 'onboardingStatus', value: 'WELCOMED' }] });
      const referred = f.step('logic.if', 'Used a referral code?', { conditions: [{ left: '{{record.referralCode}}', op: 'isNotNull', right: '' }] });
      const findRef = f.step('data.find', 'Find referrer', {
        entity: 'Customer',
        mode: 'first',
        filters: [{ field: 'inviteCode', op: 'eq', value: '{{record.referralCode}}' }],
        output: 'referrer',
      });
      const found = f.step('logic.if', 'Referrer found?', { conditions: [{ left: '{{referrer}}', op: 'isNotNull', right: '' }] });
      const bonus = f.step('logic.math', 'Add 10 credits', { left: '{{referrer.credits}}', op: '+', right: '10', output: 'newCredits' });
      const give = f.step('data.update', 'Credit referrer', { entity: 'Customer', target: '{{referrer}}', fields: [{ name: 'credits', value: '{{newCredits}}' }] });
      const tell = f.step('notify.email', 'Tell referrer', {
        to: '{{referrer.email}}',
        subject: 'You earned 10 credits',
        body: '{{record.firstName}} joined with your invite code. Your balance is now {{newCredits}} credits.',
      });
      f.chain(t, welcome, mark, referred);
      f.link(referred, findRef, 'true');
      f.chain(findRef, found);
      f.link(found, bonus, 'true');
      f.chain(bonus, give, tell);
      return f.done('Customer onboarding & referral bonus', 'Welcomes new customers and rewards whoever referred them.');
    },
  },
  {
    id: 'daily-sales-report',
    name: 'Daily sales report',
    category: 'Reporting',
    description: 'Every morning at 07:00: collect paid orders from the last 24 hours, compute order count, revenue and average order value, store a report row and email finance.',
    highlights: ['Cron schedule', 'Date filters (now-1d)', 'Count / sum / average', 'Branch on empty result'],
    entities: [ORDER, REPORT],
    build: () => {
      const f = new Flow();
      const t = f.step('trigger.schedule', 'Every day at 07:00', { cron: '0 0 7 * * *' });
      const find = f.step('data.find', 'Paid orders, last 24h', {
        entity: 'PurchaseOrder',
        mode: 'list',
        filters: [
          { field: 'status', op: 'eq', value: 'PAID' },
          { field: 'createdAt', op: 'gte', value: '{{now-1d}}' },
        ],
        sortField: 'createdAt',
        sortDir: 'asc',
        output: 'orders',
      });
      const count = f.step('logic.aggregate', 'Count orders', { source: '{{orders}}', aggOp: 'count', output: 'orderCount' });
      const any = f.step('logic.if', 'No sales?', { conditions: [{ left: '{{orderCount}}', op: 'eq', right: '0' }] });
      const quiet = f.step('notify.email', 'Report: no sales', { to: 'finance@example.com', subject: 'Sales report {{today}}: no paid orders', body: 'There were no paid orders in the last 24 hours.' });
      const sum = f.step('logic.aggregate', 'Total revenue', { source: '{{orders}}', aggOp: 'sum', field: 'totalAmount', output: 'revenue' });
      const avg = f.step('logic.aggregate', 'Average order', { source: '{{orders}}', aggOp: 'avg', field: 'totalAmount', output: 'averageOrder' });
      const save = f.step('data.create', 'Save report', {
        entity: 'SalesReport',
        output: 'report',
        fields: [
          { name: 'reportDate', value: '{{today}}' },
          { name: 'orderCount', value: '{{orderCount}}' },
          { name: 'revenue', value: '{{revenue}}' },
          { name: 'averageOrder', value: '{{averageOrder}}' },
        ],
      });
      const mail = f.step('notify.email', 'Email finance', {
        to: 'finance@example.com',
        subject: 'Sales report {{today}}: {{revenue}} from {{orderCount}} orders',
        body: 'Orders: {{orderCount}}\nRevenue: {{revenue}}\nAverage order: {{averageOrder}}\nReport id: {{report.id}}',
      });
      f.chain(t, find, count, any);
      f.link(any, quiet, 'true').link(any, sum, 'false');
      f.chain(sum, avg, save, mail);
      return f.done('Daily sales report', 'Summarises yesterday’s paid orders and emails finance.');
    },
  },
  {
    id: 'payment-webhook',
    name: 'Payment provider webhook',
    category: 'Integrations',
    description: 'Receives payment events, verifies a shared secret, matches the order by payment reference, then marks it paid or, on refund, cancels it and puts the stock back.',
    highlights: ['Webhook + secret', 'Event-type routing', 'Restock on refund', 'Unknown events ignored'],
    entities: [PRODUCT, ORDER],
    build: () => {
      const f = new Flow();
      const t = f.step('trigger.webhook', 'Payment event received', { path: '/webhooks/payments', secret: 'change-me' });
      const find = f.step('data.find', 'Find order by payment ref', {
        entity: 'PurchaseOrder',
        mode: 'first',
        filters: [{ field: 'paymentRef', op: 'eq', value: '{{input.data.id}}' }],
        output: 'order',
      });
      const known = f.step('logic.if', 'Order found?', { conditions: [{ left: '{{order}}', op: 'isNotNull', right: '' }] });
      const unknown = f.step('control.stop', 'Unknown payment', { outcome: 'error', message: 'No order for payment {{input.data.id}}' });
      const isPaid = f.step('logic.if', 'Payment succeeded?', { conditions: [{ left: '{{input.type}}', op: 'eq', right: 'payment.succeeded' }] });
      const markPaid = f.step('data.update', 'Mark paid', { entity: 'PurchaseOrder', target: '{{order}}', fields: [{ name: 'status', value: 'PAID' }] });
      const receipt = f.step('notify.email', 'Send receipt', { to: '{{order.customerEmail}}', subject: 'Payment received for order #{{order.id}}', body: 'We received {{order.totalAmount}}. Thank you!' });
      const isRefund = f.step('logic.if', 'Refund?', { conditions: [{ left: '{{input.type}}', op: 'eq', right: 'payment.refunded' }] });
      const ignore = f.step('control.stop', 'Ignore other events', { outcome: 'success', message: 'Ignored event {{input.type}}' });
      const cancel = f.step('data.update', 'Cancel order', { entity: 'PurchaseOrder', target: '{{order}}', fields: [{ name: 'status', value: 'CANCELLED' }] });
      const product = f.step('data.find', 'Load product', { entity: 'Product', mode: 'byId', id: '{{order.productId}}', output: 'product' });
      const restock = f.step('logic.math', 'Restocked quantity', { left: '{{product.stock}}', op: '+', right: '{{order.quantity}}', output: 'restocked' });
      const put = f.step('data.update', 'Return stock', { entity: 'Product', target: '{{product}}', fields: [{ name: 'stock', value: '{{restocked}}' }] });
      f.chain(t, find, known);
      f.link(known, isPaid, 'true').link(known, unknown, 'false');
      f.link(isPaid, markPaid, 'true').link(isPaid, isRefund, 'false');
      f.chain(markPaid, receipt);
      f.link(isRefund, cancel, 'true').link(isRefund, ignore, 'false');
      f.chain(cancel, product, restock, put);
      return f.done('Payment provider webhook', 'Keeps orders and stock in sync with payment events.');
    },
  },
  {
    id: 'cancel-stale-orders',
    name: 'Cancel stale orders',
    category: 'Maintenance',
    description: 'Nightly job that finds orders stuck in PENDING for more than 2 days, cancels each one, returns its stock, and emails operations a summary.',
    highlights: ['Cron schedule', 'For-each loop', 'Per-item lookups', 'Summary after loop'],
    entities: [PRODUCT, ORDER],
    build: () => {
      const f = new Flow();
      const t = f.step('trigger.schedule', 'Every night at 03:00', { cron: '0 0 3 * * *' });
      const find = f.step('data.find', 'Pending > 2 days', {
        entity: 'PurchaseOrder',
        mode: 'list',
        filters: [
          { field: 'status', op: 'eq', value: 'PENDING' },
          { field: 'createdAt', op: 'lt', value: '{{now-2d}}' },
        ],
        limit: 500,
        output: 'stale',
      });
      const loop = f.step('control.forEach', 'For each stale order', { list: '{{stale}}', itemVar: 'order' });
      const cancel = f.step('data.update', 'Cancel order', { entity: 'PurchaseOrder', target: '{{order}}', fields: [{ name: 'status', value: 'CANCELLED' }] });
      const product = f.step('data.find', 'Load product', { entity: 'Product', mode: 'byId', id: '{{order.productId}}', output: 'product' });
      const restock = f.step('logic.math', 'Restocked quantity', { left: '{{product.stock}}', op: '+', right: '{{order.quantity}}', output: 'restocked' });
      const put = f.step('data.update', 'Return stock', { entity: 'Product', target: '{{product}}', fields: [{ name: 'stock', value: '{{restocked}}' }] });
      const count = f.step('logic.aggregate', 'Count cancelled', { source: '{{stale}}', aggOp: 'count', output: 'cancelled' });
      const any = f.step('logic.if', 'Anything cancelled?', { conditions: [{ left: '{{cancelled}}', op: 'gt', right: '0' }] });
      const mail = f.step('notify.email', 'Notify operations', { to: 'ops@example.com', subject: 'Cancelled {{cancelled}} stale orders', body: '{{cancelled}} orders pending for over 2 days were cancelled and their stock returned.' });
      f.chain(t, find, loop);
      f.link(loop, cancel, 'each').link(loop, count, 'done');
      f.chain(cancel, product, restock, put);
      f.chain(count, any);
      f.link(any, mail, 'true');
      return f.done('Cancel stale orders', 'Cleans up abandoned orders every night.');
    },
  },
];
