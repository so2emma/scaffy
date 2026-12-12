-- ==========================================
-- Flyway Database Migration: V2__auth_tables.sql
-- Authentication and Authorization Tables
-- ==========================================

-- Table: users
CREATE TABLE auth_users (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    username VARCHAR(50) NOT NULL UNIQUE,
    email VARCHAR(100) NOT NULL UNIQUE,
    password VARCHAR(255) NOT NULL
);

-- Table: roles
CREATE TABLE auth_roles (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    name VARCHAR(20) NOT NULL UNIQUE
);

-- Table: user_roles (Many-to-Many join table)
CREATE TABLE auth_user_roles (
    user_id BIGINT NOT NULL,
    role_id BIGINT NOT NULL,
    PRIMARY KEY (user_id, role_id),
    FOREIGN KEY (user_id) REFERENCES auth_users(id) ON DELETE CASCADE,
    FOREIGN KEY (role_id) REFERENCES auth_roles(id) ON DELETE CASCADE
);

-- Insert default roles
INSERT INTO auth_roles (name) VALUES ('USER');
INSERT INTO auth_roles (name) VALUES ('ADMIN');

-- Insert a default admin user (username: admin, password: admin123)
-- Password is BCrypt hash of 'admin123'
INSERT INTO auth_users (username, email, password) 
VALUES ('admin', 'admin@example.com', '$2a$10$XptfskLsT1l/bRTLRiiCgejHqOpgXFreUnNUa35gJdCr2v2QbVFzu');

-- Assign ADMIN role to admin user
INSERT INTO auth_user_roles (user_id, role_id) 
SELECT u.id, r.id FROM auth_users u, auth_roles r WHERE u.username = 'admin' AND r.name = 'ADMIN';
