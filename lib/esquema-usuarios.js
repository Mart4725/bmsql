const mysql = require("mysql2/promise");

async function aplicarEsquemaUsuarios(db) {
    const [filas] = await db.query(`
        SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME IN ('pacientes', 'usuarios')
    `);
    const columnas = new Set(filas.map(fila => `${fila.TABLE_NAME}.${fila.COLUMN_NAME}`));
    if (!columnas.has("usuarios.rol") || !columnas.has("pacientes.usuario_id")) {
        throw new Error("Primero importa o restaura las tablas existentes de la aplicación.");
    }

    const invitaciones = [];
    if (!columnas.has("usuarios.invitacion_hash")) invitaciones.push(
        "ADD COLUMN invitacion_hash BINARY(32) NULL",
        "ADD UNIQUE KEY usuarios_invitacion (invitacion_hash)"
    );
    if (!columnas.has("usuarios.invitacion_vence")) invitaciones.push("ADD COLUMN invitacion_vence DATETIME NULL");
    if (invitaciones.length) await db.query(`ALTER TABLE usuarios ${invitaciones.join(", ")}`);

    if (!columnas.has("pacientes.cuenta_usuario_id")) {
        const tipoId = filas.find(fila => fila.TABLE_NAME === "usuarios" && fila.COLUMN_NAME === "id")?.COLUMN_TYPE;
        if (!tipoId || !/^(?:tinyint|smallint|mediumint|int|bigint)(?:\(\d+\))?(?: unsigned)?$/i.test(tipoId)) {
            throw new Error("No se reconoce el tipo de usuarios.id. Revisa el esquema antes de migrar.");
        }
        await db.query(`
            ALTER TABLE pacientes ADD COLUMN cuenta_usuario_id ${tipoId} NULL,
            ADD UNIQUE KEY pacientes_cuenta_usuario (cuenta_usuario_id),
            ADD CONSTRAINT pacientes_cuenta_usuario_fk FOREIGN KEY (cuenta_usuario_id)
                REFERENCES usuarios(id) ON DELETE SET NULL
        `);
    }
}

async function concederPermisosUsuarios(db, database, usuario, host) {
    const cuenta = `${mysql.escape(usuario)}@${mysql.escape(host)}`;
    const base = mysql.escapeId(database);
    await db.query(`GRANT UPDATE (rol, password, invitacion_hash, invitacion_vence) ON ${base}.usuarios TO ${cuenta}`);
    await db.query(`GRANT UPDATE (cuenta_usuario_id, usuario_id) ON ${base}.pacientes TO ${cuenta}`);
}

module.exports = { aplicarEsquemaUsuarios, concederPermisosUsuarios };
