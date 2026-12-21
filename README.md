[![Watch the project demonstration](./Frontend/Client_Side/docs/demo-thumbnail.png)](https://www.loom.com/share/47c27b4b01b74cbaa627456964700c62)

# E-Commerce Store

Full-stack clothing store built with React, Vite, Express, and PostgreSQL.

## Live Demo

- Frontend (Vercel): https://shop-seven-lyart.vercel.app/
- Backend API base (Railway): https://shop-production-64fa.up.railway.app

## Features

- Product browsing and product detail modal
- Persistent cart using localStorage
- User registration and cookie-based login
- Guest and authenticated order flows
- Newsletter subscription with duplicate-email protection
- Joi request validation and centralized error responses

## Project Structure

- `Frontend/Client_Side`: canonical Vite frontend
- `Server_Side`: Express API, PostgreSQL queries (`pg`), authentication, and validation
- `Server_Side/db/schema.sql`: database schema (tables, foreign keys, constraints)

The active application lives in `Frontend/Client_Side`, with the API in `Server_Side`.

## Local Setup

1. Install PostgreSQL, create a database (for example `ecommerce`), and run `Server_Side/db/schema.sql` against it.
2. Install the server dependencies:

   ```bash
   cd Server_Side
   npm install
   ```

3. Install the frontend dependencies:

   ```bash
   cd ../Frontend/Client_Side
   npm install
   ```

4. Copy `Server_Side/.env.example` to `Server_Side/.env`, set `DATABASE_URL` to your local database, and set strong secrets.
5. Copy `Frontend/Client_Side/.env.example` to `Frontend/Client_Side/.env`.
6. Start the API with `npm start` from `Server_Side`.
7. Start the frontend with `npm run dev` from `Frontend/Client_Side`.

## Deployment

- Frontend is deployed on Vercel.
- Backend is deployed on Railway.
- Vercel environment variable `VITE_API_URL` should point to your Railway backend URL.
- Railway should define these environment variables:
  - `PORT`
  - `NODE_ENV=production`
  - `DATABASE_URL` (reference to the Railway Postgres service's private URL)
  - `FRONTEND_URL=https://shop-seven-lyart.vercel.app`
  - `JWT_SECRET`
  - `GUEST_ORDER_SECRET`

## API Overview

- `GET /clothing-items`
- `POST /login/register`
- `POST /login`
- `POST /login/logout`
- `GET /orders`
- `POST /orders`
- `POST /subscribe`

## Testing

Run server tests with `npm test` from `Server_Side`. Run the frontend production check with `npm run build` from `Frontend/Client_Side`.

## Migration from MongoDB to PostgreSQL

The backend originally used MongoDB and Mongoose. I migrated it to PostgreSQL to learn relational database design and SQL. The original MongoDB version is preserved at the [`v1-mongodb`](https://github.com/zzinimo/Shop/tree/v1-mongodb) tag.


- Designed a relational schema (`clothing_items`, `users`, `orders`, `order_items`, `subscribers`) with foreign keys and `ON DELETE CASCADE`
- Replaced Mongoose models with parameterized SQL queries through `pg`, so user input is never concatenated into SQL
- Order creation runs inside a transaction, so an order and its line items are saved together or not at all
- Prices are stored as integer cents and always read from the database, never trusted from the client
- Rewrote the order tests to mock the database pool and transaction client
- After deploying, the API failed with `ECONNREFUSED 127.0.0.1:5432`. The logs showed `DATABASE_URL` was empty because the database had been created in a different Railway project than the API. Recreating it in the same project fixed the outage

## Payment Status

The checkout currently creates an order without collecting card details. A real payment provider would be integrated before accepting payments in production.
