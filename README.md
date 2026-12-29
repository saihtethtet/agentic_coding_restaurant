# Common Ground Cafe

Cafe management workspace built in the existing Angular, Express, and MySQL project.

## Start the database and API

1. Apply db/schema.sql to the existing MySQL server. It creates the cafe tables and leaves the existing tasks table and its rows intact.
2. In backend/, copy .env.example to .env. Set database credentials, a long random API_TOKEN_SECRET, and the initial owner email and password.
3. Start the API with npm install && npm start from backend/.
4. Start the Angular app with npm install && npm start from frontend/; it runs against http://localhost:4000/api.

The API creates the bootstrap owner only when the staff table is empty. Change or remove the bootstrap password after first setup. The default tax rate is 0%; set TAX_RATE to a decimal such as 0.08 to configure 8%.

## API

All /api/* endpoints except /api/health and /api/auth/login require Authorization: Bearer <token>. Sessions expire after 12 hours, and inactive staff accounts lose access on the next request.

- POST /api/auth/login — { "email": "...", "password": "..." } → { "token": "...", "user": { "id", "name", "email", "role" } }
- GET /api/auth/me
- GET /api/dashboard
- GET /api/reports/sales?from=YYYY-MM-DD&to=YYYY-MM-DD
- GET /api/transactions
- GET, POST /api/categories; PATCH, DELETE /api/categories/:id (delete hides the category)
- GET, POST /api/menu-items; PATCH, DELETE /api/menu-items/:id (delete hides the item)
- GET, POST /api/tables; PATCH, DELETE /api/tables/:id
- GET, POST /api/customers; PATCH, DELETE /api/customers/:id
- GET, POST /api/orders; GET /api/orders/:id; PATCH /api/orders/:id/status
- POST /api/orders/:id/payments
- GET, POST /api/staff; PATCH /api/staff/:id
- GET, POST /api/suppliers; PATCH, DELETE /api/suppliers/:id
- GET, POST /api/inventory; PATCH /api/inventory/:id
- POST /api/inventory/:id/movements; GET /api/inventory/:id/movements

Order creation expects { "order_type": "dine_in" | "takeaway", "table_id": 1, "customer_id": 1, "items": [{ "menu_item_id": 1, "quantity": 2 }], "notes": "..." }. table_id is required for dine-in orders; customer and notes are optional.

Order status transitions are pending → preparing → ready → served → completed. Orders may be cancelled before completion. Full payment is required to complete an order. Payment requests use { "amount": 12.5, "method": "cash" | "card" | "mobile", "reference": "..." }.

Stock movement requests use { "movement_type": "received" | "used" | "adjustment", "quantity": 4, "direction": 1, "note": "..." }; direction is required for adjustments (1 to add, -1 to remove). Stock cannot go below zero.

Roles are owner, manager, barista, and cashier. Owners administer staff; owners and managers administer menu, inventory, and suppliers; sales reporting is available to owners, managers, and cashiers. The former /api/tasks routes are retired; old task rows remain in the database for preservation.
