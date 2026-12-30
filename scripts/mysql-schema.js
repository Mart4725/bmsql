const fs = require('node:fs/promises');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const dotenv = require('dotenv');
const mysql = require('mysql2/promise');
const { aplicarEsquemaUsuarios, concederPermisosUsuarios } = require('../lib/esquema-usuarios');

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

async function importSchema() {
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
        await connection.query('CREATE DATABASE ?? CHARACTER SET ?? COLLATE ??', [database, characterSet, collation]);
        createdDatabase = true;
        await connection.query('USE ??', [database]);
        for (const table of tables) await connection.query(table.sql);
        await aplicarEsquemaUsuarios(connection);

        await connection.query(`CREATE USER ${account} IDENTIFIED BY ?`, [password]);
        createdUser = true;
        await connection.query(`GRANT SELECT, INSERT, DELETE ON ??.* TO ${account}`, [database]);
        await connection.query(`GRANT ALTER, CREATE ON ??.senales_ecg TO ${account}`, [database]);
        await concederPermisosUsuarios(connection, database, appUser, '127.0.0.1');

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

const action = process.argv[2];
if (action !== 'export' && action !== 'import') {
    console.error('Usage: node scripts/mysql-schema.js export|import');
    process.exitCode = 1;
} else {
    (action === 'export' ? exportSchema() : importSchema()).catch(error => {
        console.error(`MySQL schema ${action} failed: ${error.code || error.message}`);
        process.exitCode = 1;
    });
}
