const { Pool } = require('pg');
require('dotenv').config();

// Trim env values (avoids connection failures from accidental spaces in .env)
const env = (key, defaultValue = undefined) => {
    const v = process.env[key];
    if (v === undefined || v === null) return defaultValue;
    return typeof v === 'string' ? v.trim() : v;
};

// Validate required environment variables
const getDbConfig = () => {
    // Support DATABASE_URL (e.g., for Heroku, Supabase, etc.)
    const databaseUrl = env('DATABASE_URL');
    if (databaseUrl) {
        return {
            connectionString: databaseUrl,
            ssl: env('DB_SSL') === 'true' ? { rejectUnauthorized: false } : false,
            max: 20,
            idleTimeoutMillis: 30000,
            connectionTimeoutMillis: 10000
        };
    }

    const required = ['DB_USER', 'DB_HOST', 'DB_DATABASE'];
    const missing = required.filter((key) => !env(key));

    if (missing.length > 0) {
        throw new Error(
            `Missing required database environment variables: ${missing.join(', ')}. ` +
                'Please create a .env file (copy .env.example) and set these values.'
        );
    }

    return {
        user: env('DB_USER'),
        password: env('DB_PASSWORD') ?? '',
        host: env('DB_HOST'),
        port: parseInt(env('DB_PORT'), 10) || 5432,
        database: env('DB_DATABASE'),
        ssl: env('DB_SSL') === 'true' ? { rejectUnauthorized: false } : false,
        max: 20,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 10000
    };
};

let pool;
try {
    pool = new Pool(getDbConfig());
} catch (err) {
    console.error('Database configuration error:', err.message);
    process.exit(1);
}

// Test database connection on startup
pool.on('connect', () => {
    console.log('Database connected successfully');
});

pool.on('error', (err) => {
    console.error('Unexpected database pool error:', err.message);
});

// Create tables if they don't exist (runs automatically on startup)
const initTables = async () => {
    const createUsersTable = `
        CREATE TABLE IF NOT EXISTS users (
            id SERIAL PRIMARY KEY,
            name VARCHAR(255) NOT NULL,
            email VARCHAR(255) NOT NULL UNIQUE,
            password VARCHAR(255) NOT NULL,
            age INTEGER,
            city VARCHAR(255),
            is_active BOOLEAN DEFAULT true,
            created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
        );
    `;
    await pool.query(createUsersTable);
    console.log('Users table ready');
};

// Create database if it doesn't exist (only when using DB_* vars, not DATABASE_URL)
const ensureDatabaseExists = async () => {
    const dbName = env('DB_DATABASE');
    if (!dbName || !/^[a-zA-Z0-9_]+$/.test(dbName)) {
        throw new Error('DB_DATABASE must be set and contain only letters, numbers, and underscores');
    }
    const baseConfig = getDbConfig();
    if (baseConfig.connectionString) return; // DATABASE_URL: can't auto-create
    const tempPool = new Pool({
        ...baseConfig,
        database: 'postgres'
    });
    try {
        const client = await tempPool.connect();
        await client.query(`CREATE DATABASE ${dbName}`);
        client.release();
        console.log(`Database "${dbName}" created`);
    } catch (e) {
        if (e.code !== '42P04') throw e; // 42P04 = already exists
        // Database already exists, ignore
    } finally {
        await tempPool.end();
    }
};

// Verify connection and init tables before app starts
const verifyConnection = async () => {
    try {
        const client = await pool.connect();
        await client.query('SELECT NOW()');
        client.release();
        console.log('Database connection verified');
        await initTables();
    } catch (err) {
        // Database does not exist: create it then retry (only for DB_* config)
        if (err.code === '3D000' && !env('DATABASE_URL')) {
            console.log('Database not found, creating it...');
            await ensureDatabaseExists();
            const client = await pool.connect();
            await client.query('SELECT NOW()');
            client.release();
            console.log('Database connection verified');
            await initTables();
            return;
        }
        console.error('Failed to connect to database:', err.message);
        if (err.code) {
            console.error('Error code:', err.code);
        }
        console.error('\nTroubleshooting:');
        console.error('- Ensure PostgreSQL is running (e.g. brew services start postgresql, or pg_ctl start)');
        console.error('- In .env use no spaces: DB_DATABASE=users_database and DB_PASSWORD= (empty if no password)');
        console.error('- Try DB_HOST=localhost if 127.0.0.1 fails (or the opposite)');
        console.error('- Create the database if it does not exist: createdb users_database');
        console.error('- Port 5432 is default; set DB_PORT if yours is different');
        if (env('DB_SSL') === 'true' || env('DATABASE_URL')) {
            console.error('- For cloud DBs, try DB_SSL=true in .env');
        }
        throw err; // Re-throw so server doesn't start
    }
};

module.exports = {
    query: (text, params) => pool.query(text, params),
    pool,
    verifyConnection
};
