# Transfer the MySQL schema through GitHub

## On the computer where the app works

From the repository root, with the existing MySQL server running:

```sh
git pull --ff-only
node scripts/mysql-schema.js export
git add -- database/schema.json
git commit -m "Add MySQL schema snapshot"
git push origin main
```

The export uses the app's database settings from `.env` and `.env.local`. It writes the four table definitions, MySQL version, and database character set and collation. Review the snapshot before committing. It contains no table rows. Keep database credentials, session secrets, and patient files on their respective machines.

## Fresh setup on a machine with MySQL

Start MySQL and run these commands from the repository root:

```sh
npm ci
node scripts/mysql-schema.js import
node scripts/mysql-usuarios.js crear-admin admin@example.test "Nombre de administrador"
node server.js
```

The import creates the database with the current schema, creates a local `bmsql_app` account with the required permissions, and saves the local credentials in `.env.local`. It refuses to replace an existing database, account, or `.env.local`. On a fresh Homebrew installation, the local `root` account can connect without a password. If you have since set its password, supply it privately through `MYSQL_ADMIN_PASSWORD` when running the import and creating the first admin.

Use Node.js 22 and install the repository's npm dependencies if this is a fresh checkout. The app reads the generated `.env.local` before `.env`. Patient rows and files remain on the original computer.

## Reset a local test database

Stop the Node app, leave MySQL running, and run these commands from the updated repository:

```sh
node scripts/mysql-schema.js reset
```

The `reset` command lists the tables and views it found and asks you to type the configured database name. An older BMSQL database can have missing or extra tables. The reset verifies the replacement schema, backs up the entire current database and `uploads/`, then drops and recreates the database with empty app tables. This clears all existing accounts and clinical records, including any extra tables in that database. It leaves the upload files and local app configuration in place. Use `MYSQL_ADMIN_USER` and `MYSQL_ADMIN_PASSWORD` if the MySQL administrator account requires them. The backup path is printed before the database is replaced.

After the reset succeeds, create the first administrator and then start the app:

```sh
node scripts/mysql-usuarios.js crear-admin admin@example.test "Nombre de administrador"
npm start
```

## Upgrade an existing database

1. Stop the Node app and leave MySQL running. From the updated repository, run `node scripts/mysql-usuarios.js upgrade`. It backs up the MySQL database and the `uploads/` directory together, then applies the migration. On a machine where you have verified the doctor's existing login, you can also use `node scripts/mysql-usuarios.js upgrade staff@example.test` to assign that account the doctor role in the same run.
2. Keep the backup directory private. It defaults to `bmsql-backups` in your home directory. Use `BMSQL_BACKUP_DIR` to choose a location outside the repository. If `mysqldump` is unavailable on your `PATH`, supply its full executable path as `MYSQLDUMP_PATH`. Supply `MYSQL_ADMIN_USER` and `MYSQL_ADMIN_PASSWORD` privately if the administrator credentials differ from the app's MySQL account or passwordless `root`.
3. If an administrator already exists, use their existing login. Otherwise run `node scripts/mysql-usuarios.js crear-admin admin@example.test "Nombre de administrador"` and enter the password at the prompt. To use a verified existing account that owns no patients, run `node scripts/mysql-usuarios.js promover-admin admin@example.test` instead.
4. If you skipped the optional email during `upgrade`, or have more verified staff to migrate, run `node scripts/mysql-usuarios.js asignar-medico staff@example.test` for each one. Do this before restart for staff who already own patient records. Their existing patient assignments stay in place.
5. Start with `node server.js`. In **Usuarios**, an administrator can create doctor accounts with an initial password. In **Pacientes**, a doctor can generate a password link from an assigned patient's row. The first link creates the account with the email the doctor enters and links it to that record automatically. Later links let the patient change their password. Share the link privately using a server address the patient can reach. It expires after 24 hours, and generating a new link invalidates the previous one.

The migration can be rerun. It preserves existing IDs, records, ownership, and upload filenames. Use the schema import command only for a fresh database.

If the database was already set up before doctor account deletion was added, run `node scripts/mysql-usuarios.js migrate` to grant the app permission to transfer assigned patients when an administrator deletes a doctor. New imports already include this permission.
