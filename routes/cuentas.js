const bcrypt = require("bcrypt");
const { randomBytes } = require("node:crypto");
const { correoValido, contrasenaValida, guardarCuenta, huella } = require("../lib/cuentas");

function aceptarJSON(req, res, next) {
    if (!req.is("application/json")) return res.status(415).json({ error: "Se requiere una solicitud JSON." });
    if (!req.body || Array.isArray(req.body)) return res.status(400).json({ error: "Se requiere un objeto JSON." });
    next();
}

function normalizarCorreo(correo) {
    return typeof correo === "string" ? correo.trim().toLowerCase() : "";
}

function responderCuenta(res) {
    return res.status(201).json({ mensaje: "Cuenta lista para iniciar sesión." });
}

function errorContrasena(res) {
    return res.status(400).json({ error: "Usa una contraseña de al menos 8 caracteres y hasta 72 bytes." });
}

function conflicto(res) {
    return res.status(409).json({ error: "La cuenta ya existe o ya está vinculada." });
}

module.exports = function registrarRutasCuentas(app, conexion, permitirRolesAPI) {
    const db = conexion.cuentas;
    const soloAdmin = permitirRolesAPI("admin");
    const soloMedico = permitirRolesAPI("medico");

    app.post("/api/contrasena", aceptarJSON, async (req, res) => {
        res.set("Cache-Control", "no-store");
        const { token, password, confirmacion } = req.body;
        if (!contrasenaValida(password)) return errorContrasena(res);
        if (password !== confirmacion) return res.status(400).json({ error: "Las contraseñas no coinciden." });

        const enlaceInvalido = () => res.status(400).json({ error: "El enlace no es válido, ya se usó o venció." });
        if (typeof token !== "string" || !/^[a-f0-9]{64}$/.test(token)) return enlaceInvalido();
        const tokenHash = huella(token);

        const [[usuario]] = await db.execute(`
            SELECT u.id FROM usuarios u INNER JOIN pacientes p ON p.cuenta_usuario_id = u.id
            WHERE u.rol = 'paciente' AND u.invitacion_hash = ? AND u.invitacion_vence > UTC_TIMESTAMP()
        `, [tokenHash]);
        if (!usuario) return enlaceInvalido();

        const passwordHash = await bcrypt.hash(password, 10);
        const [resultado] = await db.execute(`
            UPDATE usuarios u INNER JOIN pacientes p ON p.cuenta_usuario_id = u.id
            SET u.password = ?, u.invitacion_hash = NULL, u.invitacion_vence = NULL
            WHERE u.id = ? AND u.rol = 'paciente' AND u.invitacion_hash = ? AND u.invitacion_vence > UTC_TIMESTAMP()
        `, [passwordHash, usuario.id, tokenHash]);
        if (!resultado.affectedRows) return enlaceInvalido();
        return res.json({ mensaje: "Contraseña guardada. Ya puedes iniciar sesión." });
    });

    app.get("/api/usuarios", soloAdmin, async (_req, res) => {
        const [usuarios] = await db.query(`
            SELECT u.id, u.nombre, u.correo, u.rol,
                (u.password = '' OR (u.rol = 'medico' AND u.invitacion_hash IS NOT NULL)) AS pendiente,
                p.id AS paciente_id
            FROM usuarios u LEFT JOIN pacientes p ON p.cuenta_usuario_id = u.id
            ORDER BY u.nombre, u.id
        `);
        return res.json(usuarios);
    });

    app.post("/api/usuarios/medicos", soloAdmin, aceptarJSON, async (req, res) => {
        const correo = normalizarCorreo(req.body.correo);
        const nombre = typeof req.body.nombre === "string" ? req.body.nombre.trim() : "";
        const { password } = req.body;
        if (!correoValido(correo) || !nombre || nombre.length > 100) {
            return res.status(400).json({ error: "Ingresa un nombre y un correo válidos." });
        }
        if (!contrasenaValida(password)) return errorContrasena(res);

        const [[existente]] = await db.execute(`
            SELECT id, rol, invitacion_hash IS NOT NULL AS pendiente FROM usuarios WHERE correo = ?
        `, [correo]);
        if (existente && (existente.rol !== "medico" || !existente.pendiente)) return conflicto(res);

        try {
            const id = await guardarCuenta(db, { nombre, correo, rol: "medico", password, id: existente?.id });
            if (!id) return conflicto(res);
            return responderCuenta(res);
        } catch (error) {
            if (error.code === "ER_DUP_ENTRY") return conflicto(res);
            throw error;
        }
    });

    app.patch("/api/usuarios/:id/rol", soloAdmin, aceptarJSON, async (req, res) => {
        const id = Number(req.params.id);
        const { rol } = req.body;
        if (!Number.isSafeInteger(id) || id < 1 || !["medico", "paciente"].includes(rol)) {
            return res.status(400).json({ error: "Selecciona una cuenta y un rol válidos." });
        }
        const [resultado] = await db.execute(`
            UPDATE usuarios u SET u.rol = ?
            WHERE u.id = ? AND u.rol IN ('medico', 'paciente') AND u.password <> '' AND u.invitacion_hash IS NULL
            AND NOT EXISTS (SELECT 1 FROM pacientes WHERE cuenta_usuario_id = u.id AND ? = 'medico')
            AND NOT EXISTS (SELECT 1 FROM pacientes WHERE usuario_id = u.id AND ? = 'paciente')
        `, [rol, id, rol, rol]);
        if (!resultado.affectedRows) {
            return res.status(409).json({ error: "El vínculo de paciente o los pacientes asignados impiden cambiar este rol." });
        }
        return res.json({ mensaje: "Rol actualizado." });
    });

    app.delete("/api/usuarios/:id/vinculo", soloAdmin, aceptarJSON, async (req, res) => {
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Cuenta no válida." });
        const [resultado] = await db.execute(`
            UPDATE pacientes p INNER JOIN usuarios u ON p.cuenta_usuario_id = u.id
            SET p.cuenta_usuario_id = NULL, u.invitacion_hash = NULL, u.invitacion_vence = NULL
            WHERE u.id = ?
        `, [id]);
        if (!resultado.affectedRows) return res.status(404).json({ error: "No se encontró la cuenta vinculada." });
        return res.json({ mensaje: "Se retiró el acceso de la cuenta al expediente." });
    });

    app.post("/api/pacientes/:id/cuenta", soloMedico, aceptarJSON, async (req, res) => {
        const id = Number(req.params.id);
        const correo = normalizarCorreo(req.body.correo);
        if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ error: "Paciente no válido." });

        const cuenta = await db.getConnection();
        try {
            await cuenta.beginTransaction();
            const [[paciente]] = await cuenta.execute(`
                SELECT nombre, cuenta_usuario_id FROM pacientes WHERE id = ? AND usuario_id = ? FOR UPDATE
            `, [id, req.usuario.id]);
            if (!paciente) {
                await cuenta.rollback();
                return res.status(404).json({ error: "Paciente no encontrado." });
            }

            let idCuenta = paciente.cuenta_usuario_id;
            if (!idCuenta) {
                if (!correoValido(correo)) {
                    await cuenta.rollback();
                    return res.status(400).json({ error: "Ingresa un correo válido para crear la cuenta." });
                }
                const [resultado] = await cuenta.execute(`
                    INSERT INTO usuarios (nombre, correo, password, rol) VALUES (?, ?, '', 'paciente')
                `, [paciente.nombre.slice(0, 100), correo]);
                idCuenta = resultado.insertId;
                await cuenta.execute("UPDATE pacientes SET cuenta_usuario_id = ? WHERE id = ?", [idCuenta, id]);
            }

            const token = randomBytes(32).toString("hex");
            const [resultado] = await cuenta.execute(`
                UPDATE usuarios SET invitacion_hash = ?, invitacion_vence = UTC_TIMESTAMP() + INTERVAL 1 DAY
                WHERE id = ? AND rol = 'paciente'
            `, [huella(token), idCuenta]);
            if (!resultado.affectedRows) {
                await cuenta.rollback();
                return conflicto(res);
            }
            await cuenta.commit();
            return res.status(201).json({
                enlace: `/contrasena#${token}`,
                mensaje: "Comparte el enlace en privado. Vence en 24 horas y solo se puede usar una vez."
            });
        } catch (error) {
            await cuenta.rollback();
            if (error.code === "ER_DUP_ENTRY") return conflicto(res);
            throw error;
        } finally {
            cuenta.release();
        }
    });
};
