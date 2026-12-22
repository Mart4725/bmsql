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

## On the Mac with Homebrew MySQL

```sh
git pull --ff-only
node scripts/mysql-schema.js import
node --env-file=.env.local server.js
```

The import creates the database from the snapshot and a local `bmsql_app` account. It refuses to replace an existing database, account, or `.env.local`. On the fresh Homebrew installation, the local `root` account can connect without a password. If you have since set its password, supply it privately through `MYSQL_ADMIN_PASSWORD` when running the import.

Use Node.js 22 and install the repository's npm dependencies if this is a fresh checkout. `--env-file` loads the generated `.env.local` for the app. Register a new app login after import. Patient rows and files remain on the original computer.
