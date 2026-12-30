const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { createInterface } = require('node:readline/promises');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');
const { aplicarEsquemaUsuarios, concederPermisosUsuarios } = require('../lib/esquema-usuarios');
const respaldar = require('./mysql-respaldo');

const root = path.resolve(__dirname, '..');
const snapshotPath = path.join(root, 'database', 'schema.json');
const localEnv = path.join(root, '.env.local');
const tableNames = ['usuarios', 'pacientes', 'historial_clinico', 'senales_ecg'];
const appUser = 'bmsql_app';

async function exportSchema() {
    dotenv.config({ path: [localEnv, path.join(root, '.env')], quiet: true });
    const database = process.env.DB_NAME;
    if (!database || !process.env.DB_USER) {
        throw new Error('Set DB_NAME and DB_USER in the working app configuration.');
    }

    const connection = await mysql.createConnection({
        host: process.env.DB_HOST || 'localhost',
        port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
        database,
        connectTimeout: 5000
    });

    let snapshot;
    try {
        await connection.query('SET SESSION sql_quote_show_create = 1');
        const [[server]] = await connection.query(`
            SELECT VERSION() AS mysqlVersion,
                   @@character_set_database AS characterSet,
                   @@collation_database AS collation
        `);
        const tables = [];
        for (const name of tableNames) {
            const [[result]] = await connection.query('SHOW CREATE TABLE ??', [name]);
            if (!result['Create Table']) throw new Error(`${name} is not a base table.`);
            const sql = result['Create Table'].replace(/^(\) ENGINE=\S+) AUTO_INCREMENT=\d+\b/m, '$1');
            tables.push({ name, sql });
        }
        snapshot = { format: 1, database, ...server, tables };
    } finally {
        await connection.end();
    }

    await fs.mkdir(path.dirname(snapshotPath), { recursive: true });
    const temporary = `${snapshotPath}.${process.pid}.tmp`;
    try {
        await fs.writeFile(temporary, `${JSON.stringify(snapshot, null, 2)}\n`, { flag: 'wx' });
        await fs.rename(temporary, snapshotPath);
    } finally {
        await fs.rm(temporary, { force: true });
    }
    console.log('Exported database/schema.json with four table definitions and no table rows.');
}

async function readSnapshot() {
    const snapshot = JSON.parse(await fs.readFile(snapshotPath, 'utf8'));
    const { database, characterSet, collation, tables } = snapshot;
    const identifier = /^[A-Za-z0-9_]{1,64}$/;
    if (snapshot.format !== 1 || ![database, characterSet, collation].every(
        value => typeof value === 'string' && identifier.test(value)
    ) || !Array.isArray(tables) || tables.length !== tableNames.length || !tables.every(
        (table, index) => table?.name === tableNames[index] &&
            typeof table.sql === 'string' && table.sql.startsWith(`CREATE TABLE \`${table.name}\` (`)
    )) {
        throw new Error('database/schema.json is not a supported schema export.');
    }
    return snapshot;
}

async function createDatabase(connection, database, { characterSet, collation }) {
    await connection.query('CREATE DATABASE ?? CHARACTER SET ?? COLLATE ??', [database, characterSet, collation]);
}

async function populateSchema(connection, database, tables) {
    await connection.query('USE ??', [database]);
    for (const table of tables) await connection.query(table.sql);
    await aplicarEsquemaUsuarios(connection);
}

async function grantAppPermissions(connection, database, user, host) {
    if (user === 'root') return;
    const account = `${mysql.escape(user)}@${mysql.escape(host)}`;
    await connection.query(`GRANT SELECT, INSERT, DELETE ON ??.* TO ${account}`, [database]);
    await connection.query(`GRANT ALTER, CREATE ON ??.senales_ecg TO ${account}`, [database]);
    await concederPermisosUsuarios(connection, database, user, host);
}

async function importSchema() {
    const snapshot = await readSnapshot();
    const { database, tables } = snapshot;

    try {
        await fs.lstat(localEnv);
        throw new Error('.env.local already exists. Move it aside before importing.');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }

    const connection = await mysql.createConnection({
        host: '127.0.0.1',
        port: Number(process.env.MYSQL_ADMIN_PORT || 3306),
        user: process.env.MYSQL_ADMIN_USER || 'root',
        password: process.env.MYSQL_ADMIN_PASSWORD,
        connectTimeout: 5000
    });
    const password = randomBytes(32).toString('hex');
    const sessionSecret = randomBytes(32).toString('hex');
    const account = `${mysql.escape(appUser)}@'127.0.0.1'`;
    let createdDatabase = false;
    let createdUser = false;
    try {
        await createDatabase(connection, database, snapshot);
        createdDatabase = true;
        await populateSchema(connection, database, tables);

        await connection.query(`CREATE USER ${account} IDENTIFIED BY ?`, [password]);
        createdUser = true;
        await grantAppPermissions(connection, database, appUser, '127.0.0.1');

        await fs.writeFile(localEnv, [
            'DB_HOST=127.0.0.1',
            `DB_NAME=${database}`,
            `DB_USER=${appUser}`,
            `DB_PASSWORD=${password}`,
            `SESSION_SECRET=${sessionSecret}`,
            ''
        ].join('\n'), { flag: 'wx', mode: 0o600 });
    } catch (error) {
        if (createdUser) await connection.query(`DROP USER ${account}`).catch(() => {
            console.error('Could not clean up the app account created by this import.');
        });
        if (createdDatabase) await connection.query('DROP DATABASE ??', [database]).catch(() => {
            console.error('Could not clean up the database created by this import.');
        });
        throw error;
    } finally {
        await connection.end();
    }
    console.log('Imported the current schema and saved local app credentials in .env.local.');
    console.log('Create your first admin with: node scripts/mysql-usuarios.js crear-admin "admin@example.test" "Admin Name"');
}

async function resetSchema() {
    if (!process.stdin.isTTY) throw new Error('Reset requires an interactive terminal.');
    const snapshot = await readSnapshot();
    const { database, tables } = snapshot;
    dotenv.config({ path: [localEnv, path.join(root, '.env')], quiet: true });
    const loopback = ['localhost', '127.0.0.1', '::1'];
    const host = process.env.DB_HOST || '127.0.0.1';
    const adminHost = process.env.MYSQL_ADMIN_HOST || host;
    if (process.env.DB_NAME !== database || !process.env.DB_USER ||
        !loopback.includes(host) || !loopback.includes(adminHost) ||
        ['mysql', 'sys', 'information_schema', 'performance_schema'].includes(database.toLowerCase())) {
        throw new Error('Reset requires a local app database matching database/schema.json.');
    }

    const appOptions = {
        host, database, port: Number(process.env.DB_PORT || 3306),
        user: process.env.DB_USER, password: process.env.DB_PASSWORD,
        connectTimeout: 5000
    };
    const adminUser = process.env.MYSQL_ADMIN_USER || 'root';
    const adminOptions = {
        host: adminHost, database, port: Number(process.env.MYSQL_ADMIN_PORT || appOptions.port),
        user: adminUser, password: process.env.MYSQL_ADMIN_PASSWORD ??
            (adminUser === appOptions.user ? appOptions.password : undefined),
        connectTimeout: 5000
    };

    const app = await mysql.createConnection(appOptions);
    let identity;
    try {
        [[identity]] = await app.query('SELECT CURRENT_USER() AS account, @@server_uuid AS serverId');
    } finally {
        await app.end();
    }
    const accountSeparator = identity.account.lastIndexOf('@');
    const appAccount = identity.account.slice(0, accountSeparator);
    const appAccountHost = identity.account.slice(accountSeparator + 1);
    if (appAccount !== appOptions.user || !appAccountHost) {
        throw new Error('Could not identify the MySQL account used by the app.');
    }

    const connection = await mysql.createConnection(adminOptions);
    try {
        const [[server]] = await connection.query("SELECT @@server_uuid AS serverId, GET_LOCK(SHA2(CONCAT(DATABASE(), ':usuarios'), 256), 10) AS locked");
        if (server.serverId !== identity.serverId || server.locked !== 1) {
            throw new Error('The administrator must connect to the same MySQL server used by the app, with no setup operation in progress.');
        }
        const [existing] = await connection.query(`
            SELECT TABLE_NAME AS name, TABLE_TYPE AS type FROM INFORMATION_SCHEMA.TABLES
            WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME
        `);
        const recognized = existing.filter(({ name, type }) =>
            type === 'BASE TABLE' && tableNames.includes(name.toLowerCase())
        );
        const inventory = existing.map(({ name, type }) => `${JSON.stringify(name)} (${type})`).join(', ');
        if (existing.length && !recognized.length) {
            throw new Error(`No BMSQL app tables found in ${database}. Found: ${inventory}. Check DB_NAME before resetting.`);
        }
        console.log(`Existing tables and views in ${database}: ${inventory || '(none)'}`);
        if (recognized.length !== tableNames.length || existing.length !== recognized.length) {
            console.log('The existing schema differs from the current app schema. All existing database objects will be backed up before replacement.');
        }

        const prompt = createInterface({ input: process.stdin, output: process.stdout });
        try {
            const answer = await prompt.question(
                `Stop Node before continuing. This replaces all of ${database}, including any extra tables. Type ${database} to confirm: `
            );
            if (answer !== database) throw new Error('Reset canceled.');
        } finally {
            prompt.close();
        }

        const verificationDatabase = `bmsql_reset_check_${randomBytes(8).toString('hex')}`;
        await createDatabase(connection, verificationDatabase, snapshot);
        try {
            await populateSchema(connection, verificationDatabase, tables);
        } finally {
            await connection.query('DROP DATABASE ??', [verificationDatabase]);
        }
        const backup = await respaldar(root, adminOptions, { incluirRutinasYEventos: true });

        try {
            await connection.query('DROP DATABASE ??', [database]);
            await createDatabase(connection, database, snapshot);
            await populateSchema(connection, database, tables);
            await grantAppPermissions(connection, database, appAccount, appAccountHost);
        } catch (error) {
            throw new Error(`Could not finish the reset (${error.code || error.message}). The SQL backup and uploads are in ${backup}.`);
        }
    } finally {
        await connection.end();
    }
    console.log(`Recreated ${database} with empty tables. Create the first admin before signing in.`);
}

const action = process.argv[2];
const actions = new Map([['export', exportSchema], ['import', importSchema], ['reset', resetSchema]]);
if (!actions.has(action)) {
    console.error('Usage: node scripts/mysql-schema.js export|import|reset');
    process.exitCode = 1;
} else {
    actions.get(action)().catch(error => {
        console.error(`MySQL schema ${action} failed: ${error.code || error.message}`);
        process.exitCode = 1;
    });
}
