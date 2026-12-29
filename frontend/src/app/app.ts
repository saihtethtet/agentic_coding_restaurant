import { Component, inject, signal } from '@angular/core';
import { UpperCasePipe } from '@angular/common';
import { CafeApiService } from './cafe-api.service';
import type { StaffUser } from './cafe-api.service';

type Page = 'dashboard' | 'orders' | 'menu' | 'tables' | 'customers' | 'inventory' | 'suppliers' | 'staff' | 'reports' | 'transactions';
type Row = any;

@Component({
  imports: [UpperCasePipe],
  selector: 'app-root',
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  protected readonly api = inject(CafeApiService);
  protected readonly page = signal<Page>('dashboard');
  protected readonly loading = signal(false);
  protected readonly saving = signal(false);
  protected readonly error = signal('');
  protected readonly success = signal('');
  protected readonly mobileNavOpen = signal(false);
  protected readonly dashboard = signal<Row>({ summary: {}, sales: [], recentOrders: [] });
  protected readonly rows = signal<Row[]>([]);
  protected readonly categories = signal<Row[]>([]);
  protected readonly menuItems = signal<Row[]>([]);
  protected readonly tables = signal<Row[]>([]);
  protected readonly customers = signal<Row[]>([]);
  protected readonly suppliers = signal<Row[]>([]);
  protected readonly cart = signal<Row[]>([]);
  protected readonly report = signal<Row>({ daily: [], byMethod: [], topItems: [] });
  protected readonly reportMax = signal(1);
  protected readonly selectedNav = signal<Page>('dashboard');
  protected readonly navItems: { id: Page; label: string; icon: string; group: string }[] = [
    { id: 'dashboard', label: 'Overview', icon: '◫', group: 'WORKSPACE' },
    { id: 'orders', label: 'Orders', icon: '▤', group: 'WORKSPACE' },
    { id: 'menu', label: 'Menu & categories', icon: '▦', group: 'WORKSPACE' },
    { id: 'tables', label: 'Tables', icon: '▥', group: 'WORKSPACE' },
    { id: 'customers', label: 'Customers', icon: '♙', group: 'RELATIONSHIPS' },
    { id: 'inventory', label: 'Inventory', icon: '▧', group: 'OPERATIONS' },
    { id: 'suppliers', label: 'Suppliers', icon: '⇄', group: 'OPERATIONS' },
    { id: 'staff', label: 'Team', icon: '♧', group: 'MANAGEMENT' },
    { id: 'reports', label: 'Sales reports', icon: '⌁', group: 'MANAGEMENT' },
    { id: 'transactions', label: 'Transactions', icon: '＄', group: 'MANAGEMENT' },
  ];

  constructor() {
    if (this.api.user()) void this.loadPage('dashboard');
  }

  protected get visibleNavItems(): typeof this.navItems {
    const role = this.api.user()?.role;
    return this.navItems.filter((item) => {
      if (item.id === 'staff') return role === 'owner' || role === 'manager';
      if (item.id === 'suppliers' || item.id === 'inventory') return ['owner', 'manager'].includes(role || '');
      if (item.id === 'reports' || item.id === 'transactions') return ['owner', 'manager', 'cashier'].includes(role || '');
      return true;
    });
  }

  protected title(): string {
    return this.navItems.find((item) => item.id === this.page())?.label || 'Overview';
  }

  protected firstName(): string { return this.api.user()?.name.split(' ')[0] || 'there'; }
  protected dateToday(): string { return new Date().toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }); }
  protected toNumber(value: unknown): number { return Number(value || 0); }
  protected maxSales(): number { return Math.max(1, ...((this.dashboard().sales || []) as Row[]).map((row) => this.toNumber(row.revenue))); }
  protected barHeight(value: unknown): number { return Math.max(5, this.toNumber(value) / this.maxSales() * 100); }
  protected lowStockCount(): number { return this.rows().filter((row) => Boolean(row.is_low_stock)).length; }
  protected activeStaffCount(): number { return this.rows().filter((row) => Boolean(row.is_active)).length; }
  protected reportSales(): number { return this.report().daily.reduce((sum: number, row: Row) => sum + this.toNumber(row.revenue), 0); }
  protected reportTransactions(): number { return this.report().daily.reduce((sum: number, row: Row) => sum + this.toNumber(row.transactions), 0); }
  protected paidAmount(order: Row): number { return this.toNumber(order.paid_amount); }
  protected balanceDue(order: Row): number { return Math.max(0, this.toNumber(order.total_amount) - this.paidAmount(order)); }
  protected reportBarWidth(value: unknown): number { return this.toNumber(value) / this.reportMax() * 100; }

  protected async signIn(event: Event, email: HTMLInputElement, password: HTMLInputElement): Promise<void> {
    event.preventDefault(); this.error.set(''); this.saving.set(true);
    try { await this.api.login(email.value.trim(), password.value); await this.loadPage('dashboard'); }
    catch (error) { this.error.set(this.api.message(error, 'Unable to sign in. Check your details and try again.')); }
    finally { this.saving.set(false); }
  }

  protected signOut(): void { this.api.logout(); this.page.set('dashboard'); this.rows.set([]); }

  protected async loadPage(page: Page): Promise<void> {
    this.page.set(page); this.selectedNav.set(page); this.mobileNavOpen.set(false); this.error.set(''); this.success.set(''); this.loading.set(true);
    try {
      switch (page) {
        case 'dashboard': this.dashboard.set(await this.api.get<Row>('dashboard')); break;
        case 'orders': {
          const [orders, items, tables, customers] = await Promise.all([this.api.get<Row[]>('orders'), this.api.get<Row[]>('menu-items'), this.api.get<Row[]>('tables'), this.api.get<Row[]>('customers')]);
          this.rows.set(orders); this.menuItems.set(items); this.tables.set(tables); this.customers.set(customers); break;
        }
        case 'menu': {
          const [items, categories] = await Promise.all([this.api.get<Row[]>('menu-items?all=true'), this.api.get<Row[]>('categories?all=true')]);
          this.rows.set(items); this.menuItems.set(items); this.categories.set(categories); break;
        }
        case 'tables': this.rows.set(await this.api.get<Row[]>('tables')); break;
        case 'customers': this.rows.set(await this.api.get<Row[]>('customers')); break;
        case 'inventory': {
          const [items, suppliers] = await Promise.all([this.api.get<Row[]>('inventory'), this.api.get<Row[]>('suppliers')]);
          this.rows.set(items); this.suppliers.set(suppliers); break;
        }
        case 'suppliers': this.rows.set(await this.api.get<Row[]>('suppliers')); break;
        case 'staff': this.rows.set(await this.api.get<Row[]>('staff')); break;
        case 'reports': {
          const report = await this.api.get<Row>('reports/sales'); this.report.set(report);
          this.reportMax.set(Math.max(1, ...report.daily.map((row: Row) => Number(row.revenue)))); break;
        }
        case 'transactions': this.rows.set(await this.api.get<Row[]>('transactions')); break;
      }
    } catch (error) { this.error.set(this.api.message(error, 'Could not load this page.')); }
    finally { this.loading.set(false); }
  }

  protected async refresh(): Promise<void> { await this.loadPage(this.page()); }

  protected async createCategory(event: Event, name: HTMLInputElement): Promise<void> {
    event.preventDefault(); if (!name.value.trim()) return;
    await this.mutate(async () => { await this.api.post('categories', { name: name.value.trim() }); name.value = ''; await this.refresh(); }, 'Category added.');
  }

  protected async toggleCategory(category: Row): Promise<void> {
    await this.mutate(async () => {
      await this.api.patch(`categories/${category.id}`, { is_active: !category.is_active });
      await this.refresh();
    }, 'Category visibility updated.');
  }

  protected async createMenuItem(event: Event, name: HTMLInputElement, categoryId: HTMLSelectElement, type: HTMLSelectElement, price: HTMLInputElement, description: HTMLInputElement): Promise<void> {
    event.preventDefault();
    await this.mutate(async () => { await this.api.post('menu-items', { name: name.value.trim(), category_id: Number(categoryId.value), item_type: type.value, price: Number(price.value), description: description.value.trim() }); name.value = ''; price.value = ''; description.value = ''; await this.refresh(); }, 'Menu item added.');
  }

  protected async setAvailability(item: Row): Promise<void> {
    await this.mutate(async () => { await this.api.patch(`menu-items/${item.id}`, { is_available: !item.is_available }); await this.refresh(); }, 'Menu updated.');
  }

  protected async createTable(event: Event, number: HTMLInputElement, capacity: HTMLInputElement): Promise<void> {
    event.preventDefault();
    await this.mutate(async () => { await this.api.post('tables', { table_number: number.value.trim(), capacity: Number(capacity.value) }); number.value = ''; capacity.value = '2'; await this.refresh(); }, 'Table added.');
  }

  protected async setTableStatus(table: Row, event: Event): Promise<void> {
    const status = (event.target as HTMLSelectElement).value;
    await this.mutate(async () => { await this.api.patch(`tables/${table.id}`, { status }); await this.refresh(); }, 'Table status updated.');
  }

  protected async createCustomer(event: Event, name: HTMLInputElement, phone: HTMLInputElement, email: HTMLInputElement): Promise<void> {
    event.preventDefault();
    await this.mutate(async () => { await this.api.post('customers', { name: name.value.trim(), phone: phone.value.trim(), email: email.value.trim() }); name.value = ''; phone.value = ''; email.value = ''; await this.refresh(); }, 'Customer added.');
  }

  protected addToCart(menuId: HTMLSelectElement, quantity: HTMLInputElement): void {
    const item = this.menuItems().find((row) => row.id === Number(menuId.value)); const count = Number(quantity.value || 1);
    if (!item || count < 1) return;
    this.cart.update((items) => {
      const found = items.find((row) => row.menu_item_id === item.id);
      return found ? items.map((row) => row.menu_item_id === item.id ? { ...row, quantity: row.quantity + count } : row) : [...items, { menu_item_id: item.id, name: item.name, unit_price: item.price, quantity: count }];
    });
    quantity.value = '1';
  }

  protected removeFromCart(id: number): void { this.cart.update((items) => items.filter((item) => item.menu_item_id !== id)); }
  protected cartTotal(): number { return this.cart().reduce((total, item) => total + item.unit_price * item.quantity, 0); }

  protected async createOrder(event: Event, orderType: HTMLSelectElement, table: HTMLSelectElement, customer: HTMLSelectElement, notes: HTMLInputElement): Promise<void> {
    event.preventDefault();
    if (!this.cart().length) { this.error.set('Add at least one item to the order.'); return; }
    const payload: Row = { order_type: orderType.value, items: this.cart().map((item) => ({ menu_item_id: item.menu_item_id, quantity: item.quantity })), notes: notes.value.trim() };
    if (orderType.value === 'dine_in') payload.table_id = Number(table.value);
    if (customer.value) payload.customer_id = Number(customer.value);
    await this.mutate(async () => { await this.api.post('orders', payload); this.cart.set([]); notes.value = ''; await this.refresh(); }, 'Order created.');
  }

  protected async setOrderStatus(order: Row, status: string): Promise<void> {
    await this.mutate(async () => { await this.api.patch(`orders/${order.id}/status`, { status }); await this.refresh(); }, `Order ${order.order_number} updated.`);
  }

  protected nextOrderStatus(order: Row): string | null {
    const next: Record<string, string> = { pending: 'preparing', preparing: 'ready', ready: 'served', served: 'completed' };
    return next[order.status] || null;
  }

  protected async takePayment(event: Event, order: Row, amount: HTMLInputElement, method: HTMLSelectElement): Promise<void> {
    event.preventDefault();
    await this.mutate(async () => { await this.api.post(`orders/${order.id}/payments`, { amount: Number(amount.value), method: method.value }); amount.value = ''; await this.refresh(); }, 'Payment recorded.');
  }

  protected async createInventory(event: Event, name: HTMLInputElement, unit: HTMLInputElement, quantity: HTMLInputElement, reorder: HTMLInputElement, cost: HTMLInputElement, supplier: HTMLSelectElement): Promise<void> {
    event.preventDefault();
    await this.mutate(async () => { await this.api.post('inventory', { name: name.value.trim(), unit: unit.value.trim(), quantity_on_hand: Number(quantity.value || 0), reorder_level: Number(reorder.value || 0), unit_cost: Number(cost.value || 0), supplier_id: supplier.value ? Number(supplier.value) : null }); name.value = ''; quantity.value = '0'; await this.refresh(); }, 'Inventory item added.');
  }

  protected async moveStock(item: Row, quantity: HTMLInputElement, type: 'received' | 'used'): Promise<void> {
    const count = Number(quantity.value); if (!count) return;
    await this.mutate(async () => { await this.api.post(`inventory/${item.id}/movements`, { movement_type: type, quantity: count }); quantity.value = ''; await this.refresh(); }, 'Stock updated.');
  }

  protected async createSupplier(event: Event, name: HTMLInputElement, contact: HTMLInputElement, phone: HTMLInputElement, email: HTMLInputElement): Promise<void> {
    event.preventDefault();
    await this.mutate(async () => { await this.api.post('suppliers', { name: name.value.trim(), contact_name: contact.value.trim(), phone: phone.value.trim(), email: email.value.trim() }); name.value = ''; contact.value = ''; phone.value = ''; email.value = ''; await this.refresh(); }, 'Supplier added.');
  }

  protected async createStaff(event: Event, name: HTMLInputElement, email: HTMLInputElement, password: HTMLInputElement, role: HTMLSelectElement): Promise<void> {
    event.preventDefault();
    await this.mutate(async () => { await this.api.post('staff', { name: name.value.trim(), email: email.value.trim(), password: password.value, role: role.value }); name.value = ''; email.value = ''; password.value = ''; await this.refresh(); }, 'Team member added.');
  }

  protected async toggleStaff(staff: Row): Promise<void> {
    await this.mutate(async () => { await this.api.patch(`staff/${staff.id}`, { is_active: !staff.is_active }); await this.refresh(); }, 'Staff access updated.');
  }

  protected async deleteCustomer(customer: Row): Promise<void> {
    if (!confirm(`Remove ${customer.name} from the customer list?`)) return;
    await this.mutate(async () => { await this.api.delete(`customers/${customer.id}`); await this.refresh(); }, 'Customer removed.');
  }

  protected money(value: unknown): string { return Number(value || 0).toLocaleString(undefined, { style: 'currency', currency: 'USD' }); }
  protected when(value: unknown): string { return value ? new Date(String(value)).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' }) : '—'; }
  protected date(value: unknown): string { return value ? new Date(String(value)).toLocaleDateString([], { month: 'short', day: 'numeric' }) : '—'; }
  protected roleName(user: StaffUser | null): string { return user?.role || 'staff'; }
  protected async retry(): Promise<void> { await this.loadPage(this.page()); }

  private async mutate(action: () => Promise<void>, message: string): Promise<void> {
    this.error.set(''); this.success.set(''); this.saving.set(true);
    try { await action(); this.success.set(message); }
    catch (error) { this.error.set(this.api.message(error, 'The change could not be saved.')); }
    finally { this.saving.set(false); }
  }
}
