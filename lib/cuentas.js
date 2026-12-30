const bcrypt = require("bcrypt");
const { createHash } = require("node:crypto");

function correoValido(correo) {
    return typeof correo === "string" && correo.length <= 100 &&
        /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(correo);
}

function contrasenaValida(password) {
    return typeof password === "string" && password.length >= 8 &&
        Buffer.byteLength(password, "utf8") <= 72;
}

function huella(secreto) {
    return createHash("sha256").update(secreto).digest();
}

async function guardarCuenta(db, { nombre, correo, rol, password, id }) {
    const hash = await bcrypt.hash(password, 10);

    if (id) {
        const [resultado] = await db.execute(`
            UPDATE usuarios SET password = ?, invitacion_hash = NULL, invitacion_vence = NULL
            WHERE id = ? AND correo = ? AND rol = ? AND invitacion_hash IS NOT NULL
        `, [hash, id, correo, rol]);
        return resultado.affectedRows ? id : null;
    }

    const [resultado] = await db.execute(`
        INSERT INTO usuarios (nombre, correo, password, rol) VALUES (?, ?, ?, ?)
    `, [nombre, correo, hash, rol]);
    return resultado.insertId;
}

module.exports = { correoValido, contrasenaValida, guardarCuenta, huella };
