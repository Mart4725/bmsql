const path = require("node:path");
const readline = require("node:readline/promises");
const { Writable } = require("node:stream");
const mysql = require("mysql2/promise");
const bcrypt = require("bcrypt");
const { correoValido, contrasenaValida } = require("../lib/cuentas");
const { aplicarEsquemaUsuarios, concederPermisosUsuarios } = require("../lib/esquema-usuarios");
const respaldar = require("./mysql-respaldo");

const raiz = path.join(__dirname, "..");
require("dotenv").config({ path: [path.join(raiz, ".env.local"), path.join(raiz, ".env")], quiet: true });

async function migrar(db) {
    await aplicarEsquemaUsuarios(db);
    const usuario = process.env.DB_USER;
    if (usuario !== "root") {
        const [cuentas] = await db.execute("SELECT Host FROM mysql.user WHERE User = ?", [usuario]);
        for (const { Host } of cuentas) await concederPermisosUsuarios(db, process.env.DB_NAME, usuario, Host);
    }
    console.log("Migración de usuarios aplicada.");
}

async function leerContrasena() {
    if (!process.stdin.isTTY) throw new Error("Usa una terminal interactiva para crear el administrador.");
    const oculto = new Writable({ write(_chunk, _encoding, callback) { callback(); } });
    const entrada = readline.createInterface({ input: process.stdin, output: oculto, terminal: true });
    entrada.on("SIGINT", () => entrada.close());
    try {
        process.stdout.write("Contraseña del administrador: ");
        const password = await entrada.question("");
        process.stdout.write("\nConfirma la contraseña: ");
        const confirmacion = await entrada.question("");
        if (!contrasenaValida(password) || password !== confirmacion) {
            throw new Error("Usa una contraseña de al menos 8 caracteres y hasta 72 bytes. Los valores deben coincidir.");
        }
        return password;
    } finally {
        entrada.close();
        process.stdout.write("\n");
    }
}

async function ejecutar() {
    const [accion, correoIngresado, nombre] = process.argv.slice(2);
    const correo = correoIngresado?.trim().toLowerCase();
    const actualizar = accion === "upgrade" || accion === "migrate";
    if (!["upgrade", "migrate", "crear-admin", "promover-admin", "asignar-medico"].includes(accion) ||
        (!actualizar && !correoValido(correo)) ||
        (accion === "upgrade" && correoIngresado && !correoValido(correo)) ||
        (accion === "crear-admin" && (!nombre?.trim() || nombre.trim().length > 100))) {
        throw new Error('Uso: node scripts/mysql-usuarios.js upgrade [correo-del-médico] | migrate | crear-admin correo "Nombre" | promover-admin correo | asignar-medico correo');
    }
    if (!process.env.DB_NAME || !process.env.DB_USER) throw new Error("Configura DB_NAME y DB_USER.");

    const usuarioAdmin = process.env.MYSQL_ADMIN_USER || "root";
    const opciones = {
        host: process.env.MYSQL_ADMIN_HOST || process.env.DB_HOST || "127.0.0.1",
        port: Number(process.env.MYSQL_ADMIN_PORT || 3306),
        user: usuarioAdmin,
        password: process.env.MYSQL_ADMIN_PASSWORD ?? (usuarioAdmin === process.env.DB_USER ? process.env.DB_PASSWORD : undefined),
        database: process.env.DB_NAME
    };
    const db = await mysql.createConnection(opciones);
    try {
        const [[{ bloqueo }]] = await db.execute("SELECT GET_LOCK(SHA2(CONCAT(DATABASE(), ':usuarios'), 256), 10) AS bloqueo");
        if (bloqueo !== 1) throw new Error("Hay otra operación de configuración de usuarios en curso.");
        if (actualizar) {
            if (accion === "upgrade") {
                if (correo) {
                    const [[cuenta]] = await db.execute("SELECT id FROM usuarios WHERE correo = ? AND rol IN ('paciente', 'medico')", [correo]);
                    if (!cuenta) throw new Error("No se encontró la cuenta del médico. Verifica el correo antes de actualizar.");
                }
                await respaldar(raiz, opciones);
            }
            await migrar(db);
            if (!correo || accion === "migrate") return;
        }

        if (accion === "crear-admin" || accion === "promover-admin") {
            const [[admin]] = await db.query("SELECT id FROM usuarios WHERE rol = 'admin' LIMIT 1");
            if (admin) throw new Error("Ya existe un administrador.");
        }

        if (accion === "crear-admin") {
            const hash = await bcrypt.hash(await leerContrasena(), 10);
            await db.execute("INSERT INTO usuarios (nombre, correo, password, rol) VALUES (?, ?, ?, 'admin')", [nombre.trim(), correo, hash]);
        } else {
            const rol = accion === "promover-admin" ? "admin" : "medico";
            const [resultado] = await db.execute(`
                UPDATE usuarios u SET u.rol = ?
                WHERE u.correo = ? AND u.rol IN ('paciente', 'medico')
                    AND u.password <> '' AND u.invitacion_hash IS NULL
                    AND NOT EXISTS (SELECT 1 FROM pacientes WHERE cuenta_usuario_id = u.id)
                    AND (? <> 'admin' OR NOT EXISTS (SELECT 1 FROM pacientes WHERE usuario_id = u.id))
            `, [rol, correo, rol]);
            if (resultado.affectedRows !== 1) throw new Error("Selecciona una cuenta activa sin vínculo como paciente. Usa una cuenta separada de administrador si ya tiene pacientes asignados.");
        }
        console.log("Cuenta configurada.");
    } finally {
        await db.end();
    }
}

ejecutar().catch(error => {
    console.error(error.code || error.message);
    process.exitCode = 1;
});
