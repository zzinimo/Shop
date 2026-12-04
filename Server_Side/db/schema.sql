
DROP TABLE IF EXISTS subscribers;


DROP TABLE IF EXISTS order_items;


DROP TABLE IF EXISTS orders;


DROP TABLE IF EXISTS users;


DROP TABLE IF EXISTS clothing_items;

-- clothing item table

CREATE TABLE clothing_items(id SERIAL PRIMARY KEY,
																													src TEXT NOT NULL UNIQUE,
																													price INT NOT NULL CHECK(price >= 0),
																													description TEXT NOT NULL);

-- users table

CREATE TABLE users(id SERIAL PRIMARY KEY,
																				user_name TEXT NOT NULL CHECK(LENGTH(TRIM(user_name)) BETWEEN 3 AND 20),
																				created_at TIMESTAMP NOT NULL DEFAULT NOW(),
																				role TEXT NOT NULL DEFAULT 'customer' CHECK(role IN('customer', 'admin')),
																				email TEXT UNIQUE NOT NULL,
																				password_hash TEXT NOT NULL);

-- orders tabls

CREATE TABLE orders(id SERIAL PRIMARY KEY,
																					created_at TIMESTAMP NOT NULL DEFAULT NOW(),
																					subtotal INT NOT NULL CHECK(subtotal > 0),
																					shipping INT NOT NULL CHECK(shipping >= 0),
																					total_purchase_price INT NOT NULL CHECK(total_purchase_price > 0),
																					user_id INT REFERENCES users(id), -- users goes above
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN('pending', 'paid', 'shipped', 'delivered', 'cancelled')),
																					fname TEXT, lname TEXT, email TEXT NOT NULL,
																					shipping_address TEXT NOT NULL);

-- order_items table

CREATE TABLE order_items
				(id SERIAL PRIMARY KEY,
						quantity INT NOT NULL CHECK(quantity > 0),
						description TEXT NOT NULL,
						price INT NOT NULL CHECK(price > 0),
						product_id INT NOT NULL REFERENCES clothing_items(id),
						src TEXT NOT NULL,
						order_id INT NOT NULL REFERENCES orders(id) ON DELETE CASCADE);

-- Subscriber table

CREATE TABLE subscribers(id SERIAL PRIMARY KEY,
																										email TEXT NOT NULL UNIQUE,
																										created_at TIMESTAMP NOT NULL DEFAULT NOW());