const { execFile } = require("node:child_process");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { promisify } = require("node:util");

const ejecutar = promisify(execFile);

function valorOpcion(valor) {
    return '"' + String(valor).replace(/\\/g, "\\\\").replace(/"/g, '\\"')
        .replace(/\r/g, "\\r").replace(/\n/g, "\\n").replace(/\t/g, "\\t") + '"';
}

async function encontrarMysqldump() {
    if (process.env.MYSQLDUMP_PATH) return process.env.MYSQLDUMP_PATH;
    for (const prefijo of ["/opt/homebrew", "/usr/local"]) {
        const candidato = path.join(prefijo, "opt", "mysql@8.4", "bin", "mysqldump");
        try {
            await fs.access(candidato, fs.constants.X_OK);
            return candidato;
        } catch (error) {
            if (error.code !== "ENOENT" && error.code !== "EACCES") throw error;
        }
    }
    return "mysqldump";
}

module.exports = async function respaldar(raiz, opciones, { incluirRutinasYEventos = false } = {}) {
    const destino = path.resolve(process.env.BMSQL_BACKUP_DIR || path.join(os.homedir(), "bmsql-backups"));
    const dentroDelRepo = directorio => {
        const relativo = path.relative(raiz, directorio);
        return relativo === "" || (!path.isAbsolute(relativo) && relativo.split(path.sep)[0] !== "..");
    };
    if (dentroDelRepo(destino)) throw new Error("El respaldo debe quedar fuera del repositorio.");
    await fs.mkdir(destino, { recursive: true, mode: 0o700 });
    const destinoReal = await fs.realpath(destino);
    if (dentroDelRepo(destinoReal)) throw new Error("El respaldo debe quedar fuera del repositorio.");

    const fecha = new Date().toISOString().replace(/[:.]/g, "-");
    const carpeta = await fs.mkdtemp(path.join(destinoReal, `${fecha}-`));
    try {
        const temporal = await fs.mkdtemp(path.join(os.tmpdir(), "bmsql-mysql-"));
        try {
            const configuracion = path.join(temporal, "client.cnf");
            await fs.writeFile(configuracion, [
                "[client]", `password=${valorOpcion(opciones.password ?? "")}`, ""
            ].join("\n"), { mode: 0o600, flag: "wx" });

            const salida = path.join(carpeta, "database.sql");
            await fs.writeFile(salida, "", { mode: 0o600, flag: "wx" });
            await ejecutar(await encontrarMysqldump(), [
                `--defaults-file=${configuracion}`, "--protocol=TCP",
                `--host=${opciones.host}`, `--port=${opciones.port}`, `--user=${opciones.user}`,
                "--single-transaction", "--quick", "--no-tablespaces", "--set-gtid-purged=OFF",
                ...(incluirRutinasYEventos ? ["--routines", "--events"] : []),
                `--result-file=${salida}`, "--databases", "--", opciones.database
            ], { env: { ...process.env, MYSQL_TEST_LOGIN_FILE: path.join(temporal, "login.cnf") } });
            if (!(await fs.stat(salida)).size) throw new Error("El respaldo SQL está vacío.");
        } finally {
            await fs.rm(temporal, { recursive: true, force: true });
        }

        const uploads = path.join(raiz, "uploads");
        const origen = await fs.lstat(uploads).catch(error => {
            if (error.code !== "ENOENT") throw error;
            return null;
        });
        if (origen && !origen.isDirectory()) throw new Error("uploads debe ser un directorio local.");
        if (origen) await fs.cp(uploads, path.join(carpeta, "uploads"), { recursive: true });
    } catch (error) {
        await fs.rm(carpeta, { recursive: true, force: true });
        if (error.code === "ENOENT") throw new Error("No se encontró mysqldump. Instálalo o define MYSQLDUMP_PATH.");
        if (typeof error.stderr === "string" && error.stderr.trim()) {
            throw new Error(`mysqldump falló: ${error.stderr.trim()}`);
        }
        throw error;
    }
    console.log(`Respaldo local creado en ${carpeta}`);
    return carpeta;
};
