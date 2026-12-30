require("dotenv").config({ path: [".env.local", ".env"] });

const express = require("express");
const session = require("express-session");
const bcrypt = require("bcrypt");
const path = require("path");
const http = require("http");
const { randomBytes } = require("node:crypto");
const { Server } = require("socket.io");
const multer = require("multer");
const fs = require("fs");
const FileType = require("file-type");
const registrarRutasCuentas = require("./routes/cuentas");
const { huella } = require("./lib/cuentas");

const conexion = require("./config/db");

const app = express();
const PORT = process.env.PORT || 3000;

// Crear servidor HTTP compartido con Express y Socket.IO.
const servidor = http.createServer(app);

// Inicializar WebSockets.
const io = new Server(servidor, {
    cors: {
        origin: false
    }
});

// ========================================
// VALIDAR CONFIGURACIÓN
// ========================================

if (
    !process.env.SESSION_SECRET ||
    process.env.SESSION_SECRET.length < 32
) {
    throw new Error(
        "SESSION_SECRET no existe o es demasiado corto. Revisa tu archivo .env."
    );
}

console.log("Importando db.js");

// ========================================
// CARPETAS DE ARCHIVOS
// ========================================

const carpetaUploads = path.join(__dirname, "uploads");
const carpetaPacientes = path.join(carpetaUploads, "pacientes");
const carpetaECG = path.join(carpetaUploads, "ecg");

fs.mkdirSync(carpetaPacientes, { recursive: true });
fs.mkdirSync(carpetaECG, { recursive: true });

// ========================================
// FUNCIONES AUXILIARES
// ========================================

function eliminarArchivo(archivo) {
    if (archivo) {
        fs.unlink(archivo, (error) => {
            if (error && error.code !== "ENOENT") {
                console.error("Error al eliminar archivo:", error);
            }
        });
    }
}

function escaparHTML(valor) {
    return String(valor ?? "").replace(/[&<>"']/g, caracter => {
        const equivalencias = {
            "&": "&amp;",
            "<": "&lt;",
            ">": "&gt;",
            '"': "&quot;",
            "'": "&#39;"
        };

        return equivalencias[caracter];
    });
}

function mostrarMensajeHTML(res, titulo, mensaje, tipo = "error") {
    const exito = tipo === "exito";
    const color = exito ? "#198754" : "#dc3545";
    const icono = exito ? "✓" : "!";
    const enlace = "/";
    const textoEnlace = "Volver al inicio de sesión";

    return res.status(exito ? 200 : 400).send(`
        <!DOCTYPE html>
        <html lang="es">
        <head>
            <meta charset="UTF-8">
            <meta name="viewport" content="width=device-width, initial-scale=1.0">
            <title>${escaparHTML(titulo)} | e-Salud</title>
            <link rel="stylesheet" href="/style.css">

            <style>
                body {
                    box-sizing: border-box;
                    min-height: 100vh;
                    padding: 90px 20px 20px;
                    display: flex;
                    justify-content: center;
                    align-items: center;
                }

                .mensaje-card {
                    width: 100%;
                    max-width: 420px;
                    box-sizing: border-box;
                    padding: 35px;
                    background: white;
                    border-radius: 15px;
                    box-shadow: 0 4px 15px rgba(0,0,0,.10);
                    text-align: center;
                }

                .icono {
                    width: 65px;
                    height: 65px;
                    margin: 0 auto 20px;
                    display: flex;
                    align-items: center;
                    justify-content: center;
                    border-radius: 50%;
                    background: ${color};
                    color: white;
                    font-size: 35px;
                    font-weight: bold;
                }

                .mensaje-card h2 {
                    color: ${color};
                    margin-bottom: 15px;
                }

                .mensaje-card p {
                    color: #555;
                    line-height: 1.6;
                    margin-bottom: 25px;
                }

                .enlace {
                    display: block;
                    width: 100%;
                    box-sizing: border-box;
                    padding: 12px;
                    background: #0d6efd;
                    color: white;
                    border-radius: 8px;
                    text-decoration: none;
                    font-weight: bold;
                }

                .enlace:hover {
                    background: #0b5ed7;
                    color: white;
                }

                .navbar {
                    box-sizing: border-box;
                    position: fixed;
                    top: 0;
                    left: 0;
                    z-index: 10;
                    width: 100%;
                }
            </style>
        </head>

        <body>
            <div class="navbar">
                Plataforma e-Salud Cardiovascular
            </div>

            <main class="mensaje-card">
                <div class="icono">${icono}</div>
                <h2>${escaparHTML(titulo)}</h2>
                <p>${escaparHTML(mensaje)}</p>

                <a class="enlace" href="${enlace}">
                    ${textoEnlace}
                </a>
            </main>
        </body>
        </html>
    `);
}


// ========================================
// DECODIFICADOR DE SEÑALES WFDB 212
// ========================================

function convertir12Bits(valor) {
    // Convertir entero de 12 bits a entero con signo.
    return valor & 0x800
        ? valor - 4096
        : valor;
}

function decodificarWFDB212(buffer, numeroCanales, muestras) {

    const totalMuestras = numeroCanales * muestras;
    const bytesNecesarios = Math.ceil(totalMuestras / 2) * 3;

    if (buffer.length < bytesNecesarios) {
        throw new Error(
            "El archivo DAT está incompleto. " +
            "No contiene todos los bytes indicados por el encabezado."
        );
    }

    const canales = Array.from(
        { length: numeroCanales },
        () => []
    );

    let indiceMuestra = 0;

    for (
        let posicion = 0;
        posicion + 2 < bytesNecesarios;
        posicion += 3
    ) {

        const b0 = buffer[posicion];
        const b1 = buffer[posicion + 1];
        const b2 = buffer[posicion + 2];

        // Primera muestra de 12 bits.
        const muestra1 = convertir12Bits(
            b0 | ((b1 & 0x0F) << 8)
        );

        // Segunda muestra de 12 bits.
        const muestra2 = convertir12Bits(
            b2 | ((b1 & 0xF0) << 4)
        );

        if (indiceMuestra < totalMuestras) {
            const canal = indiceMuestra % numeroCanales;

            canales[canal].push(muestra1);
            indiceMuestra++;
        }

        if (indiceMuestra < totalMuestras) {
            const canal = indiceMuestra % numeroCanales;

            canales[canal].push(muestra2);
            indiceMuestra++;
        }
    }

    if (indiceMuestra !== totalMuestras) {
        throw new Error(
            "No se pudieron decodificar todas las muestras del ECG."
        );
    }

    return canales;
}


// ========================================
// CONFIGURACIÓN DE MULTER
// ========================================

const almacenamiento = multer.diskStorage({

    destination: (req, file, cb) => {

        if (
            file.fieldname === "archivo_ecg" ||
            file.fieldname === "archivo_datos"
        ) {
            return cb(null, carpetaECG);
        }

        if (file.fieldname === "foto") {
            return cb(null, carpetaPacientes);
        }

        return cb(new Error("Campo de archivo no permitido"));
    },

    filename: (req, file, cb) => {

        const extension = path.extname(file.originalname).toLowerCase();

        if (req.nombreRegistroECG) {
            return cb(null, req.nombreRegistroECG + extension);
        }

        const nombreArchivo =
            `${Date.now()}-${Math.round(Math.random() * 1e9)}${extension}`;

        cb(null, nombreArchivo);
    }
});

const subirArchivos = multer({

    storage: almacenamiento,

    limits: {
        fileSize: 10 * 1024 * 1024
    },

    fileFilter: (req, file, cb) => {

        const extensionesPermitidas = {
            foto: [".jpg", ".jpeg", ".png", ".webp"],
            archivo_ecg: [".hea"],
            archivo_datos: [".dat"]
        };

        const extension = path.extname(file.originalname).toLowerCase();

        const permitidas =
            extensionesPermitidas[file.fieldname] || [];

        if (!permitidas.includes(extension)) {
            return cb(
                new Error("El formato del archivo no está permitido")
            );
        }

        cb(null, true);
    }
});


// ========================================
// VALIDAR CONTENIDO REAL DE LOS ARCHIVOS
// ========================================

async function validarContenidoArchivo(req, res, next) {

    try {

        if (!req.file) {
            return next();
        }

        // ========================================
        // VALIDAR FOTOGRAFÍAS
        // ========================================

        if (req.file.fieldname === "foto") {

            const tipo = await FileType.fromFile(req.file.path);

            const tiposPermitidos = [
                "image/jpeg",
                "image/png",
                "image/webp"
            ];

            if (!tipo || !tiposPermitidos.includes(tipo.mime)) {

                eliminarArchivo(req.file.path);

                return res.status(400).json({
                    error: "El contenido de la fotografía no es válido."
                });
            }

            return next();
        }

        // ========================================
        // VALIDAR ARCHIVOS ECG .HEA
        // ========================================

        if (req.file.fieldname === "archivo_ecg") {

            const contenido = await fs.promises.readFile(req.file.path);

            const texto = contenido.toString("utf8");

            // Verificar que no esté vacío

            if (contenido.length === 0) {

                eliminarArchivo(req.file.path);

                return res.status(400).json({
                    error: "El archivo ECG está vacío."
                });
            }

            // Verificar que sea texto válido

            if (
                contenido.includes(0) ||
                texto.includes("\uFFFD")
            ) {

                eliminarArchivo(req.file.path);

                return res.status(400).json({
                    error: "El archivo ECG no contiene texto válido."
                });
            }

            // Eliminar BOM si existe

            const textoLimpio = texto
                .replace(/^\uFEFF/, "")
                .trim();

            // Obtener primera línea del encabezado WFDB

            const primeraLinea = textoLimpio
                .split(/\r?\n/)[0]
                .trim();

            const partes = primeraLinea.split(/\s+/);

            /*
                Estructura habitual de la primera línea:

                nombre_registro numero_señales frecuencia muestras

                Ejemplo:

                registro 2 360 10000
            */

            if (partes.length < 3) {

                eliminarArchivo(req.file.path);

                return res.status(400).json({
                    error: "El encabezado ECG no tiene una estructura WFDB válida."
                });
            }

            // Validar número de señales

            const numeroSenales = Number(partes[1]);

            if (
                !Number.isInteger(numeroSenales) ||
                numeroSenales <= 0
            ) {

                eliminarArchivo(req.file.path);

                return res.status(400).json({
                    error: "El encabezado ECG contiene un número de señales no válido."
                });
            }

            // Validar frecuencia de muestreo

            const frecuencia = Number.parseFloat(partes[2]);

            if (
                !Number.isFinite(frecuencia) ||
                frecuencia <= 0
            ) {

                eliminarArchivo(req.file.path);

                return res.status(400).json({
                    error: "La frecuencia de muestreo del ECG no es válida."
                });
            }

            return next();
        }

        eliminarArchivo(req.file.path);

        return res.status(400).json({
            error: "Tipo de archivo no permitido."
        });

    } catch (error) {

        console.error("Error al validar archivo:", error);

        if (req.file) {
            eliminarArchivo(req.file.path);
        }

        return res.status(500).json({
            error: "No fue posible validar el archivo."
        });
    }
}

function validarParECG(req, res, next) {

    const encabezado = req.files?.archivo_ecg?.[0];
    const datos = req.files?.archivo_datos?.[0];

    function limpiarArchivos() {
        eliminarArchivo(encabezado?.path);
        eliminarArchivo(datos?.path);
    }

    if (!encabezado || !datos) {
        limpiarArchivos();

        return res.status(400).json({
            error: "Debes seleccionar los archivos .hea y .dat."
        });
    }

    try {

        const texto = fs.readFileSync(
            encabezado.path,
            "utf8"
        ).replace(/^\uFEFF/, "");

        const lineas = texto.split(/\r?\n/);
        const indices = [];
        for (const [indice, linea] of lineas.entries()) {
            if (linea.trim() && !linea.trim().startsWith("#")) {
                indices.push(indice);
            }
        }

        const principal = lineas[indices[0]]?.trim().split(/\s+/) || [];

        const numeroCanales = Number(principal[1]);
        const frecuencia = Number.parseFloat(principal[2]);
        const muestras = Number(principal[3]);

        if (
            principal.length < 4 ||
            !Number.isInteger(numeroCanales) ||
            numeroCanales < 1 ||
            !Number.isFinite(frecuencia) ||
            frecuencia <= 0 ||
            !Number.isInteger(muestras) ||
            muestras <= 0
        ) {
            limpiarArchivos();

            return res.status(400).json({
                error: "El encabezado ECG no tiene una estructura válida."
            });
        }

        if (indices.length < numeroCanales + 1) {
            limpiarArchivos();

            return res.status(400).json({
                error: "Faltan especificaciones de los canales ECG."
            });
        }

        const nombreDatos = path.basename(
            lineas[indices[1]].trim().split(/\s+/)[0]
        ).toLowerCase();

        // Todos los canales deben apuntar a un único archivo WFDB 212.
        for (let i = 1; i <= numeroCanales; i++) {

            const indice = indices[i];
            const partes = lineas[indice].trim().split(/\s+/);

            if (
                !nombreDatos.endsWith(".dat") ||
                path.basename(partes[0]).toLowerCase() !== nombreDatos ||
                Number(partes[1]) !== 212
            ) {
                limpiarArchivos();

                return res.status(400).json({
                    error:
                        "El formato de los datos no coincide " +
                        "con el encabezado. Se requiere formato 212."
                });
            }

            lineas[indice] = lineas[indice].replace(/^(\s*)\S+/, `$1${datos.filename}`);
        }

        // Guardar los nombres nuevos en el encabezado sin alterar la señal.
        lineas[indices[0]] = lineas[indices[0]].replace(
            /^(\s*)\S+/,
            `$1${req.nombreRegistroECG}`
        );
        fs.writeFileSync(encabezado.path, lineas.join(texto.includes("\r\n") ? "\r\n" : "\n"));

        req.ecgMetadata = {
            canales: numeroCanales,
            frecuencia,
            muestras
        };

        next();

    } catch (error) {

        console.error("Error validando par ECG:", error);

        limpiarArchivos();

        return res.status(400).json({
            error: "No fue posible validar los archivos ECG."
        });

    }
}

// ========================================
// MIDDLEWARE GENERAL
// ========================================

app.use(express.json());

app.use(express.urlencoded({
    extended: true
}));

// ========================================
// CONFIGURACIÓN DE SESIONES
// ========================================

if (process.env.NODE_ENV === "production") {
    app.set("trust proxy", 1);
}

const sessionMiddleware = session({

    secret: process.env.SESSION_SECRET,

    resave: false,

    saveUninitialized: false,

    cookie: {
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        maxAge: 1000 * 60 * 60
    }
});

// Express utilizará esta sesión.
app.use(sessionMiddleware);

// Socket.IO utilizará exactamente la misma sesión.
io.engine.use(sessionMiddleware);

// ========================================
// VERIFICAR SESIÓN PARA PÁGINAS
// ========================================

async function obtenerUsuarioActivo(sesion) {
    if (!sesion?.id || !sesion.credencial) return null;
    const [[usuario]] = await conexion.cuentas.execute(`
        SELECT id, nombre, correo, rol FROM usuarios
        WHERE id = ? AND SHA2(password, 256) = ?
    `, [sesion.id, sesion.credencial]);
    return usuario || null;
}

// ========================================
// VERIFICAR SESIÓN PARA APIS
// ========================================

async function verificarSesion(req, res, next) {
    res.set("Cache-Control", "no-store");
    req.usuario = await obtenerUsuarioActivo(req.session?.usuario);
    if (req.usuario) return next();
    return res.redirect("/");
}

function permitirRolesAPI(...roles) {
    return async (req, res, next) => {
        res.set("Cache-Control", "no-store");
        req.usuario = await obtenerUsuarioActivo(req.session?.usuario);
        if (!req.usuario) return res.status(401).json({ error: "Debes iniciar sesión." });
        if (!roles.includes(req.usuario.rol)) {
            return res.status(403).json({ error: "No tienes permiso para realizar esta acción." });
        }
        next();
    };
}

const soloMedico = permitirRolesAPI("medico");
const lecturaClinica = permitirRolesAPI("medico", "paciente");

function columnaPaciente(usuario) {
    return usuario.rol === "medico" ? "usuario_id" : "cuenta_usuario_id";
}


// ========================================
// OBTENER SEGMENTO ECG PARA WEBSOCKETS
// ========================================

async function obtenerSegmentoECG(idECG, usuario, inicioSolicitado) {

    const id = Number(idECG);
    const inicioPedido = Number(inicioSolicitado);

    if (
        !Number.isSafeInteger(id) ||
        id < 1 ||
        !Number.isFinite(inicioPedido) ||
        inicioPedido < 0
    ) {
        throw new Error("Los parámetros del ECG no son válidos.");
    }

    // 1. Verificar propiedad del registro.

    const sql = `
        SELECT
            s.id,
            s.archivo_ecg,
            s.archivo_dat
        FROM senales_ecg AS s
        INNER JOIN pacientes AS p
            ON p.id = s.paciente_id
        WHERE s.id = ?
        AND p.${columnaPaciente(usuario)} = ?
        LIMIT 1
    `;

    const registros = await new Promise((resolve, reject) => {
        conexion.query(sql, [id, usuario.id], (error, filas) => {
            if (error) return reject(error);
            resolve(filas);
        });
    });

    if (!registros.length) {
        throw new Error("ECG no encontrado o sin permisos.");
    }

    const registro = registros[0];

    const archivoHEA = registro.archivo_ecg;
    const archivoDAT = registro.archivo_dat;

    if (
        !archivoHEA ||
        !archivoDAT ||
        !/^[a-zA-Z0-9._-]+\.hea$/i.test(archivoHEA) ||
        !/^[a-zA-Z0-9._-]+\.dat$/i.test(archivoDAT)
    ) {
        throw new Error("El par de archivos ECG no es válido.");
    }

    // 2. Leer archivos.

    const rutaHEA = path.join(carpetaECG, archivoHEA);
    const rutaDAT = path.join(carpetaECG, archivoDAT);

    const [textoHEA, bufferDAT] = await Promise.all([
        fs.promises.readFile(rutaHEA, "utf8"),
        fs.promises.readFile(rutaDAT)
    ]);

    // 3. Interpretar encabezado.

    const lineas = textoHEA
        .replace(/^\uFEFF/, "")
        .split(/\r?\n/)
        .map(linea => linea.trim())
        .filter(linea =>
            linea.length > 0 &&
            !linea.startsWith("#")
        );

    const principal = lineas[0]?.split(/\s+/) || [];

    const numeroCanales = Number(principal[1]);
    const frecuencia = Number.parseFloat(principal[2]);
    const muestras = Number(principal[3]);

    if (
        !Number.isInteger(numeroCanales) ||
        numeroCanales < 1 ||
        !Number.isFinite(frecuencia) ||
        frecuencia <= 0 ||
        !Number.isSafeInteger(muestras) ||
        muestras < 1 ||
        lineas.length < numeroCanales + 1
    ) {
        throw new Error("El encabezado HEA no es válido.");
    }

    // 4. Calibración de canales.

    const informacionCanales = [];

    for (let i = 0; i < numeroCanales; i++) {

        const partes = lineas[i + 1].split(/\s+/);

        if (
            partes.length < 8 ||
            path.basename(partes[0]) !== partes[0] ||
            path.extname(partes[0]).toLowerCase() !== ".dat" ||
            Number(partes[1]) !== 212 ||
            partes[0].toLowerCase() !==
                lineas[1].split(/\s+/)[0].toLowerCase()
        ) {
            throw new Error("El encabezado no es compatible con WFDB 212.");
        }

        const coincidencia =
            /^(\d+(?:\.\d+)?)(?:\((-?\d+)\))?$/.exec(partes[2]);

        if (!coincidencia) {
            throw new Error("La ganancia del canal no es válida.");
        }

        const ganancia = Number(coincidencia[1]);

        const baselineExplicito =
            coincidencia[2] !== undefined
                ? Number(coincidencia[2])
                : null;

        const resolucionADC = Number(partes[3]);
        const adcZero = Number(partes[4]);

        const baseline =
            baselineExplicito !== null
                ? baselineExplicito
                : adcZero;

        if (
            !Number.isFinite(ganancia) ||
            ganancia <= 0 ||
            !Number.isInteger(resolucionADC) ||
            !Number.isInteger(adcZero) ||
            !Number.isFinite(baseline)
        ) {
            throw new Error("La calibración del ECG no es válida.");
        }

        informacionCanales.push({
            nombre: partes.slice(8).join(" ") || `Canal ${i + 1}`,
            ganancia,
            baseline,
            unidades: "mV"
        });
    }

    // 5. Validar y decodificar WFDB 212.

    const bytesNecesarios =
        Math.ceil((numeroCanales * muestras) / 2) * 3;

    if (bufferDAT.length < bytesNecesarios) {
        throw new Error("El archivo DAT está incompleto.");
    }

    const canalesDigitales = decodificarWFDB212(
        bufferDAT,
        numeroCanales,
        muestras
    );

    // 6. Seleccionar intervalo de 10 segundos.

    const duracionTotal = muestras / frecuencia;

    const inicio = Math.min(
        inicioPedido,
        Math.max(0, duracionTotal - 1 / frecuencia)
    );

    const indiceInicial = Math.floor(inicio * frecuencia);

    const indiceFinal = Math.min(
        muestras,
        indiceInicial + Math.ceil(10 * frecuencia)
    );

    // 7. Crear eje de tiempo.

    const tiempo = [];

    for (let i = indiceInicial; i < indiceFinal; i++) {
        tiempo.push(Number((i / frecuencia).toFixed(4)));
    }

    // 8. Convertir ambos canales a mV.

    const canales = informacionCanales.map((canal, indiceCanal) => {

        const datos = [];

        for (let i = indiceInicial; i < indiceFinal; i++) {

            const digital = canalesDigitales[indiceCanal][i];

            const fisico =
                (digital - canal.baseline) / canal.ganancia;

            datos.push(Number(fisico.toFixed(5)));
        }

        return {
            nombre: canal.nombre,
            ganancia: canal.ganancia,
            baseline: canal.baseline,
            unidades: canal.unidades,
            datos
        };
    });

    // 9. Devolver información.

    return {
        success: true,
        id: registro.id,
        frecuencia,
        muestras,
        duracionSegundos: duracionTotal,
        inicioVisualizado: inicio,
        duracionVisualizada: tiempo.length / frecuencia,
        totalPuntos: tiempo.length,
        canales,
        tiempo
    };
}


// ========================================
// CONEXIONES WEBSOCKET PARA ECG
// ========================================

async function verificarLecturaSocket(socket) {
    const sesion = socket.request.session;
    if (!sesion?.usuario?.id) throw new Error("No has iniciado sesión.");
    await new Promise((resolve, reject) => {
        sesion.reload(error => error ? reject(new Error("La sesión ya no está activa.")) : resolve());
    });
    const usuario = await obtenerUsuarioActivo(socket.request.session.usuario);
    if (!usuario || !["medico", "paciente"].includes(usuario.rol)) {
        throw new Error("No tienes permiso para ver señales ECG.");
    }
    return usuario;
}

io.use((socket, next) => {
    verificarLecturaSocket(socket).then(() => next(), () => next(new Error("Acceso a ECG no autorizado.")));
});

io.on("connection", (socket) => {

    console.log("Visor ECG conectado:", socket.id);

    socket.on("ecg:solicitar-segmento", async (datos, responder) => {

        try {

            const usuario = await verificarLecturaSocket(socket);

            const resultado = await obtenerSegmentoECG(
                datos.id,
                usuario,
                datos.inicio
            );

            if (typeof responder === "function") {
                responder({
                    ok: true,
                    resultado
                });
            }

        } catch (error) {

            console.error("Error WebSocket ECG:", error);

            if (typeof responder === "function") {
                responder({
                    ok: false,
                    error: error.message
                });
            }
        }
    });

    socket.on("disconnect", () => {
        console.log("Visor ECG desconectado:", socket.id);
    });

});


// ========================================
// PÁGINA PRINCIPAL - LOGIN
// ========================================

app.get(["/", "/login.html"], async (req, res) => {
    if (await obtenerUsuarioActivo(req.session?.usuario)) {
        return res.redirect("/plataforma");
    }

    return res.sendFile(path.join(__dirname, "public", "login.html"));
});

app.get("/registro.html", (req, res) => {
    res.redirect("/");
});

app.get("/contrasena", (_req, res) => {
    res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" });
    res.sendFile(path.join(__dirname, "public", "contrasena.html"));
});

registrarRutasCuentas(app, conexion, permitirRolesAPI);

const archivosPublicos = express.static(path.join(__dirname, "public"), { index: false });
app.use((req, res, next) => {
    if (["/style.css", "/cuentas.css", "/avatar-predeterminado.svg", "/seleccionar-paciente.js"].includes(req.path)) {
        return archivosPublicos(req, res, next);
    }
    next();
});

// ========================================
// INICIAR SESIÓN
// ========================================

app.post("/login", async (req, res) => {

    try {

        const { correo, password } = req.body;

        if (
            typeof correo !== "string" ||
            typeof password !== "string" ||
            !correo.trim() ||
            !password
        ) {

            return mostrarMensajeHTML(
                res,
                "Campos obligatorios",
                "Ingresa tu correo electrónico y contraseña."
            );
        }

        const correoNormalizado = correo.trim().toLowerCase();

        const sql = `
            SELECT id, nombre, correo, password, rol
            FROM usuarios
            WHERE correo = ? AND password <> '' AND (rol = 'paciente' OR invitacion_hash IS NULL)
            LIMIT 1
        `;

        conexion.query(
            sql,
            [correoNormalizado],
            async (error, resultados) => {

                try {

                    if (error) {

                        console.error(
                            "Error al consultar usuario:",
                            error
                        );

                        return mostrarMensajeHTML(
                            res,
                            "Error del servidor",
                            "No fue posible verificar tus datos."
                        );
                    }

                    if (resultados.length === 0) {

                        return mostrarMensajeHTML(
                            res,
                            "Datos incorrectos",
                            "El correo o la contraseña no son correctos."
                        );
                    }

                    const usuario = resultados[0];

                    const passwordCorrecta = await bcrypt.compare(
                        password,
                        usuario.password
                    );

                    if (!passwordCorrecta) {

                        return mostrarMensajeHTML(
                            res,
                            "Datos incorrectos",
                            "El correo o la contraseña no son correctos."
                        );
                    }

                    req.session.regenerate((errorSesion) => {

                        if (errorSesion) {

                            console.error(
                                "Error al crear sesión:",
                                errorSesion
                            );

                            return mostrarMensajeHTML(
                                res,
                                "Error al iniciar sesión",
                                "No fue posible crear tu sesión."
                            );
                        }

                        req.session.usuario = {
                            id: usuario.id,
                            credencial: huella(usuario.password).toString("hex")
                        };

                        console.log(
                            "Usuario inició sesión:",
                            usuario.correo
                        );

                        req.session.save((errorGuardar) => {

                            if (errorGuardar) {

                                console.error(
                                    "Error al guardar sesión:",
                                    errorGuardar
                                );

                                return mostrarMensajeHTML(
                                    res,
                                    "Error al iniciar sesión",
                                    "No fue posible guardar tu sesión."
                                );
                            }

                            return res.redirect("/plataforma");
                        });
                    });

                } catch (error) {

                    console.error(
                        "Error durante autenticación:",
                        error
                    );

                    if (!res.headersSent) {

                        return mostrarMensajeHTML(
                            res,
                            "Error del servidor",
                            "Ocurrió un problema al validar tus datos."
                        );
                    }
                }
            }
        );

    } catch (error) {

        console.error("Error general en login:", error);

        if (!res.headersSent) {

            return mostrarMensajeHTML(
                res,
                "Error del servidor",
                "No fue posible procesar tu solicitud."
            );
        }
    }
});

// ========================================
// PLATAFORMA Y PÁGINAS PROTEGIDAS
// ========================================

function paginaAutorizada(archivo, ...roles) {
    return (req, res) => {
        if (!roles.includes(req.usuario.rol)) return res.redirect("/plataforma");
        return res.sendFile(path.join(__dirname, "public", archivo));
    };
}

app.get(["/plataforma", "/index.html"], verificarSesion, (req, res) => {
    if (req.usuario.rol === "paciente") return res.redirect("/mi-salud");
    return paginaAutorizada("index.html", "medico", "admin")(req, res);
});

app.get("/mi-salud", verificarSesion, paginaAutorizada("mi-salud.html", "paciente"));
app.get("/usuarios", verificarSesion, paginaAutorizada("usuarios.html", "admin"));
app.get(["/pacientes", "/pacientes.html"], verificarSesion, paginaAutorizada("pacientes.html", "medico"));
app.get(["/historial", "/historial.html"], verificarSesion, paginaAutorizada("historial.html", "medico", "paciente"));
app.get(["/senales-ecg", "/senalecg.html", "/senales-ecg.html"], verificarSesion, paginaAutorizada("senalecg.html", "medico", "paciente"));

app.get("/api/sesion", permitirRolesAPI("admin", "medico", "paciente"), (req, res) => {
    res.json({ rol: req.usuario.rol });
});

// ========================================
// API: LISTAR PACIENTES DEL USUARIO
// ========================================

app.get(
    "/api/pacientes",
    lecturaClinica,
    (req, res) => {

        const sql = `
            SELECT
                p.id,
                p.nombre,
                p.fecha_nacimiento,

                TIMESTAMPDIFF(
                    YEAR,
                    p.fecha_nacimiento,
                    CURDATE()
                ) AS edad,

                p.foto_perfil,
                p.fecha_registro,
                cuenta.id IS NOT NULL AS tiene_cuenta,
                h.peso,
                h.estatura

            FROM pacientes p

            LEFT JOIN usuarios cuenta ON cuenta.id = p.cuenta_usuario_id
            LEFT JOIN historial_clinico h
                ON h.paciente_id = p.id
                AND h.id = (
                    SELECT MAX(h2.id)
                    FROM historial_clinico h2
                    WHERE h2.paciente_id = p.id
                )

            WHERE p.${columnaPaciente(req.usuario)} = ?

            ORDER BY p.nombre ASC
        `;

        conexion.query(
            sql,
            [req.usuario.id],
            (error, resultados) => {

                if (error) {

                    console.error(
                        "Error al listar pacientes:",
                        error
                    );

                    return res.status(500).json({
                        error: "No fue posible consultar los pacientes."
                    });
                }

                return res.json(resultados);
            }
        );
    }
);

// ========================================
// API: REGISTRAR PACIENTE
// ========================================

app.post(
    "/api/pacientes",
    soloMedico,
    subirArchivos.single("foto"),
    validarContenidoArchivo,
    (req, res) => {

        const {
            nombre,
            fecha_nacimiento,
            peso,
            estatura
        } = req.body;

        // VALIDAR NOMBRE Y FECHA

        if (
            typeof nombre !== "string" ||
            !nombre.trim() ||
            nombre.trim().length > 120 ||
            typeof fecha_nacimiento !== "string" ||
            !/^\d{4}-\d{2}-\d{2}$/.test(fecha_nacimiento)
        ) {

            if (req.file) eliminarArchivo(req.file.path);

            return res.status(400).json({
                error: "Ingresa un nombre y una fecha de nacimiento válidos."
            });
        }

        const fecha = new Date(
            `${fecha_nacimiento}T00:00:00Z`
        );

        if (
            Number.isNaN(fecha.getTime()) ||
            fecha.toISOString().slice(0, 10) !== fecha_nacimiento ||
            fecha > new Date()
        ) {

            if (req.file) eliminarArchivo(req.file.path);

            return res.status(400).json({
                error: "La fecha de nacimiento no es válida."
            });
        }

        // VALIDAR PESO Y ESTATURA

        const pesoNum = Number(peso);
        const estaturaNum = Number(estatura);

        if (
            peso === undefined ||
            peso === "" ||
            estatura === undefined ||
            estatura === "" ||
            !Number.isFinite(pesoNum) ||
            !Number.isFinite(estaturaNum) ||
            pesoNum <= 0 ||
            pesoNum > 500 ||
            estaturaNum <= 0 ||
            estaturaNum > 3
        ) {

            if (req.file) eliminarArchivo(req.file.path);

            return res.status(400).json({
                error: "Ingresa un peso y una estatura válidos."
            });
        }

        const foto = req.file
            ? req.file.filename
            : null;

        const usuarioId = req.usuario.id;

        const sqlPaciente = `
            INSERT INTO pacientes
                (usuario_id, nombre, fecha_nacimiento, foto_perfil)
            VALUES (?, ?, ?, ?)
        `;

        conexion.beginTransaction((error) => {

            if (error) {

                if (req.file) eliminarArchivo(req.file.path);

                console.error(
                    "Error al iniciar transacción:",
                    error
                );

                return res.status(500).json({
                    error: "No fue posible iniciar el registro."
                });
            }

            conexion.query(
                sqlPaciente,
                [
                    usuarioId,
                    nombre.trim(),
                    fecha_nacimiento,
                    foto
                ],
                (error, resultado) => {

                    if (error) {

                        return conexion.rollback(() => {

                            if (req.file) {
                                eliminarArchivo(req.file.path);
                            }

                            console.error(
                                "Error al registrar paciente:",
                                error
                            );

                            return res.status(500).json({
                                error: "No fue posible registrar al paciente."
                            });
                        });
                    }

                    const pacienteId = resultado.insertId;

                    const sqlHistorial = `
                        INSERT INTO historial_clinico
                            (paciente_id, peso, estatura, observaciones)
                        VALUES (?, ?, ?, ?)
                    `;

                    conexion.query(
                        sqlHistorial,
                        [
                            pacienteId,
                            pesoNum,
                            estaturaNum,
                            "Registro inicial"
                        ],
                        (error) => {

                            if (error) {

                                return conexion.rollback(() => {

                                    if (req.file) {
                                        eliminarArchivo(req.file.path);
                                    }

                                    console.error(
                                        "Error al guardar historial:",
                                        error
                                    );

                                    return res.status(500).json({
                                        error: "No fue posible guardar los datos clínicos."
                                    });
                                });
                            }

                            conexion.commit((error) => {

                                if (error) {

                                    return conexion.rollback(() => {

                                        if (req.file) {
                                            eliminarArchivo(req.file.path);
                                        }

                                        console.error(
                                            "Error al confirmar transacción:",
                                            error
                                        );

                                        return res.status(500).json({
                                            error: "No fue posible confirmar el registro."
                                        });
                                    });
                                }

                                return res.status(201).json({
                                    success: true,
                                    mensaje: "Paciente registrado correctamente.",
                                    id: pacienteId
                                });
                            });
                        }
                    );
                }
            );
        });
    }
);

// ========================================
// API: HISTORIAL INDIVIDUAL DEL PACIENTE
// ========================================

app.get(
    "/api/pacientes/:id",
    lecturaClinica,
    (req, res) => {

        const id = Number(req.params.id);

        if (!Number.isSafeInteger(id) || id < 1) {

            return res.status(400).json({
                error: "Identificador no válido."
            });
        }

        const sqlPaciente = `
            SELECT
                id,
                nombre,
                fecha_nacimiento,

                TIMESTAMPDIFF(
                    YEAR,
                    fecha_nacimiento,
                    CURDATE()
                ) AS edad,

                foto_perfil,
                fecha_registro

            FROM pacientes

            WHERE id = ?
            AND ${columnaPaciente(req.usuario)} = ?
        `;

        conexion.query(
            sqlPaciente,
            [id, req.usuario.id],
            (error, pacientes) => {

                if (error) {

                    console.error(error);

                    return res.status(500).json({
                        error: "No fue posible consultar al paciente."
                    });
                }

                if (pacientes.length === 0) {

                    return res.status(404).json({
                        error: "Paciente no encontrado."
                    });
                }

                // CONSULTAR HISTORIAL CLÍNICO

                const sqlHistorial = `
                    SELECT
                        id,
                        peso,
                        estatura,
                        observaciones,
                        fecha_registro

                    FROM historial_clinico

                    WHERE paciente_id = ?

                    ORDER BY fecha_registro DESC, id DESC
                `;

                conexion.query(
                    sqlHistorial,
                    [id],
                    (error, historial) => {

                        if (error) {

                            console.error(error);

                            return res.status(500).json({
                                error: "No fue posible consultar el historial clínico."
                            });
                        }

                        // CONSULTAR SEÑALES ECG

                        const sqlECG = `
                            SELECT
                                id,
                                archivo_ecg,
                                archivo_dat,
                                descripcion,
                                fecha_registro

                            FROM senales_ecg

                            WHERE paciente_id = ?

                            ORDER BY fecha_registro DESC, id DESC
                        `;

                        conexion.query(
                            sqlECG,
                            [id],
                            (error, senales) => {

                                if (error) {

                                    console.error(error);

                                    return res.status(500).json({
                                        error: "No fue posible consultar las señales ECG."
                                    });
                                }

                                return res.json({
                                    paciente: pacientes[0],
                                    puedeEditar: req.usuario.rol === "medico",
                                    historial: historial,
                                    senalesECG: senales,
                                    senales: senales
                                });
                            }
                        );
                    }
                );
            }
        );
    }
);

// ========================================
// API: AGREGAR REGISTRO CLÍNICO
// ========================================

app.post(
    "/api/pacientes/:id/consultas",
    soloMedico,
    (req, res) => {

        const id = Number(req.params.id);

        const {
            peso,
            estatura,
            observaciones
        } = req.body;

        const pesoNum = Number(peso);
        const estaturaNum = Number(estatura);

        if (
            !Number.isSafeInteger(id) ||
            id < 1 ||
            peso === undefined ||
            peso === "" ||
            estatura === undefined ||
            estatura === "" ||
            !Number.isFinite(pesoNum) ||
            pesoNum <= 0 ||
            pesoNum > 500 ||
            !Number.isFinite(estaturaNum) ||
            estaturaNum <= 0 ||
            estaturaNum > 3 ||
            typeof observaciones !== "string" ||
            observaciones.trim().length > 5000
        ) {

            return res.status(400).json({
                error: "Revisa el peso, la estatura y las observaciones."
            });
        }

        const sql = `
            INSERT INTO historial_clinico
                (paciente_id, peso, estatura, observaciones)

            SELECT
                id, ?, ?, ?

            FROM pacientes

            WHERE id = ?
            AND usuario_id = ?
        `;

        conexion.query(
            sql,
            [
                pesoNum,
                estaturaNum,
                observaciones.trim(),
                id,
                req.usuario.id
            ],
            (error, resultado) => {

                if (error) {

                    console.error(error);

                    return res.status(500).json({
                        error: "No fue posible guardar el registro clínico."
                    });
                }

                if (resultado.affectedRows === 0) {

                    return res.status(404).json({
                        error: "Paciente no encontrado."
                    });
                }

                return res.status(201).json({
                    mensaje: "Registro clínico guardado correctamente."
                });
            }
        );
    }
);

// ========================================
// API: SUBIR SEÑAL ECG .HEA
// ========================================

app.post(
    "/api/pacientes/:id/ecg",

    soloMedico,

    (req, res, next) => {
        const id = Number(req.params.id);
        if (!Number.isSafeInteger(id) || id < 1) {
            return res.status(400).json({ error: "Datos del registro no válidos." });
        }

        const fecha = new Date().toISOString().replace(/[-:.]/g, "");
        req.nombreRegistroECG = `paciente${id}_${fecha}_${randomBytes(6).toString("hex")}`;
        next();
    },

    subirArchivos.fields([
        { name: "archivo_ecg", maxCount: 1 },
        { name: "archivo_datos", maxCount: 1 }
    ]),

    validarParECG,

    (req, res) => {

        const id = Number(req.params.id);

        const encabezado = req.files.archivo_ecg[0];
        const datos = req.files.archivo_datos[0];

        const descripcion =
            typeof req.body.descripcion === "string"
                ? req.body.descripcion.trim()
                : "";

        if (descripcion.length > 255) {

            eliminarArchivo(encabezado.path);
            eliminarArchivo(datos.path);

            return res.status(400).json({
                error: "Datos del registro no válidos."
            });
        }

        const sql = `
            INSERT INTO senales_ecg
                (
                    paciente_id,
                    archivo_ecg,
                    archivo_dat,
                    descripcion,
                    frecuencia_muestreo,
                    numero_canales
                )

            SELECT
                id, ?, ?, ?, ?, ?

            FROM pacientes

            WHERE id = ?
            AND usuario_id = ?
        `;

        conexion.query(
            sql,
            [
               encabezado.filename,
               datos.filename,
               descripcion || null,
               req.ecgMetadata.frecuencia,
               req.ecgMetadata.canales,
               id,
               req.usuario.id
            ],
            (error, resultado) => {

                if (error || resultado.affectedRows === 0) {

                    eliminarArchivo(encabezado.path);
                    eliminarArchivo(datos.path);

                    console.error(error);

                    return res.status(error ? 500 : 404).json({
                        error: error
                            ? "No fue posible guardar el ECG."
                            : "Paciente no encontrado."
                    });
                }

                return res.status(201).json({
                    success: true,
                    mensaje: "Señal ECG registrada correctamente.",
                    id: resultado.insertId
                });

            }
        );

    }
);

// ========================================
// MOSTRAR FOTO DE PERFIL
// SOLO SI PERTENECE AL USUARIO
// ========================================

app.get(
    "/archivos/pacientes/:archivo",
    lecturaClinica,
    (req, res) => {

        const archivo = req.params.archivo;

        if (!/^[a-zA-Z0-9._-]+$/.test(archivo)) {

            return res.status(400).send(
                "Nombre de archivo no válido."
            );
        }

        const sql = `
            SELECT p.id

            FROM pacientes p

            WHERE p.foto_perfil = ?
            AND p.${columnaPaciente(req.usuario)} = ?

            LIMIT 1
        `;

        conexion.query(
            sql,
            [archivo, req.usuario.id],
            (error, resultados) => {

                if (error) {

                    console.error(error);

                    return res.status(500).send(
                        "No fue posible consultar la fotografía."
                    );
                }

                if (resultados.length === 0) {

                    return res.status(404).send(
                        "Fotografía no encontrada."
                    );
                }

                return res.sendFile(
                    path.join(carpetaPacientes, archivo),
                    (error) => {

                        if (error && !res.headersSent) {

                            return res.status(
                                error.statusCode === 404 ? 404 : 500
                            ).send(
                                "No fue posible abrir la fotografía."
                            );
                        }
                    }
                );
            }
        );
    }
);

// ========================================
// DESCARGAR ECG POR NOMBRE DE ARCHIVO
// ========================================

app.get(
    "/archivos/ecg/:archivo",
    lecturaClinica,
    (req, res) => {

        const archivo = req.params.archivo;

        if (!/^[a-zA-Z0-9._-]+$/.test(archivo)) {

            return res.status(400).send(
                "Nombre de archivo no válido."
            );
        }

        const sql = `
            SELECT s.id

            FROM senales_ecg AS s

            INNER JOIN pacientes AS p
                ON p.id = s.paciente_id

            WHERE s.archivo_ecg = ?
            AND p.${columnaPaciente(req.usuario)} = ?

            LIMIT 1
        `;

        conexion.query(
            sql,
            [archivo, req.usuario.id],
            (error, resultados) => {

                if (error) {

                    console.error(error);

                    return res.status(500).send(
                        "No fue posible consultar el archivo ECG."
                    );
                }

                if (resultados.length === 0) {

                    return res.status(404).send(
                        "Archivo ECG no encontrado."
                    );
                }

                return res.download(
                    path.join(carpetaECG, archivo),
                    archivo,
                    (error) => {

                        if (error && !res.headersSent) {

                            return res.status(
                                error.statusCode === 404 ? 404 : 500
                            ).send(
                                "No fue posible descargar el archivo ECG."
                            );
                        }
                    }
                );
            }
        );
    }
);

// ========================================
// DESCARGAR ECG POR ID
// RUTA QUE UTILIZA senales-ecg.html
// ========================================

app.get(
    "/api/ecg/:id/archivo",
    lecturaClinica,
    (req, res) => {

        const idECG = Number(req.params.id);

        if (!Number.isSafeInteger(idECG) || idECG < 1) {

            return res.status(400).json({
                error: "Identificador de ECG no válido."
            });
        }

        const sql = `
            SELECT
                s.archivo_ecg

            FROM senales_ecg AS s

            INNER JOIN pacientes AS p
                ON p.id = s.paciente_id

            WHERE s.id = ?
            AND p.${columnaPaciente(req.usuario)} = ?

            LIMIT 1
        `;

        conexion.query(
            sql,
            [
                idECG,
                req.usuario.id
            ],
            (error, resultados) => {

                if (error) {

                    console.error(
                        "Error al consultar ECG:",
                        error
                    );

                    return res.status(500).json({
                        error: "No fue posible consultar el archivo ECG."
                    });
                }

                if (resultados.length === 0) {

                    return res.status(404).json({
                        error: "Archivo ECG no encontrado."
                    });
                }

                const archivo = resultados[0].archivo_ecg;

                if (!/^[a-zA-Z0-9._-]+$/.test(archivo)) {

                    return res.status(400).json({
                        error: "Nombre de archivo no válido."
                    });
                }

                return res.download(
                    path.join(carpetaECG, archivo),
                    archivo,
                    (error) => {

                        if (error && !res.headersSent) {

                            console.error(
                                "Error al descargar ECG:",
                                error
                            );

                            return res.status(
                                error.statusCode === 404 ? 404 : 500
                            ).json({
                                error: "No fue posible descargar el archivo ECG."
                            });
                        }
                    }
                );
            }
        );
    }
);

// ========================================
// API: OBTENER DATOS PARA GRAFICAR EL ECG
// ========================================

app.get(
    "/api/ecg/:id/datos",
    lecturaClinica,
    async (req, res) => {

        try {

            const resultado = await obtenerSegmentoECG(
                req.params.id,
                req.usuario,
                req.query.inicio ?? 0
            );

            return res.json(resultado);

        } catch (error) {

            console.error("Error al obtener ECG:", error);

            return res.status(400).json({
                error: error.message
            });
        }
    }
);

// ========================================
// PERFIL DEL USUARIO
// ========================================

app.get(
    "/perfil",
    verificarSesion,
    (req, res) => {

        const nombre = escaparHTML(
            req.usuario.nombre
        );

        const correo = escaparHTML(
            req.usuario.correo
        );

        return res.send(`
            <!DOCTYPE html>
            <html lang="es">
            <head>
                <meta charset="UTF-8">
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Perfil | e-Salud</title>
                <link rel="stylesheet" href="/style.css">
            </head>

            <body>
                <main style="
                    background:white;
                    padding:30px;
                    border-radius:15px;
                    max-width:450px;
                    margin:60px auto;
                    box-shadow:0 4px 15px rgba(0,0,0,.10);
                ">
                    <h1>Perfil del usuario</h1>

                    <p><strong>Nombre:</strong> ${nombre}</p>
                    <p><strong>Correo:</strong> ${correo}</p>

                    <a href="/plataforma">
                        Regresar a la plataforma
                    </a>
                </main>
            </body>
            </html>
        `);
    }
);

// ========================================
// CERRAR SESIÓN
// ========================================

app.get("/logout", (req, res) => {

    if (!req.session) {
        return res.redirect("/");
    }

    req.session.destroy((error) => {

        if (error) {

            console.error(
                "Error al cerrar sesión:",
                error
            );

            return res.status(500).send(`
                <!DOCTYPE html>
                <html lang="es">
                <head>
                    <meta charset="UTF-8">
                    <title>Error | e-Salud</title>
                    <link rel="stylesheet" href="/style.css">
                </head>
                <body>
                    <main style="
                        background:white;
                        padding:30px;
                        margin:60px auto;
                        max-width:420px;
                        text-align:center;
                        border-radius:15px;
                    ">
                        <h2>No fue posible cerrar la sesión</h2>
                        <a href="/plataforma">Volver a la plataforma</a>
                    </main>
                </body>
                </html>
            `);
        }

        res.clearCookie("connect.sid", {
            path: "/",
            httpOnly: true,
            sameSite: "lax",
            secure: process.env.NODE_ENV === "production"
        });

        return res.redirect("/");
    });
});

// ========================================
// MANEJO DE ERRORES DE MULTER Y SERVIDOR
// ========================================

app.use((error, req, res, next) => {

    console.error("Error del servidor:", error);

    if (res.headersSent) {
        return next(error);
    }

    if (error instanceof multer.MulterError) {

        if (error.code === "LIMIT_FILE_SIZE") {

            return res.status(400).json({
                error: "El archivo supera el límite permitido de 10 MB."
            });
        }

        return res.status(400).json({
            error: "Error al cargar el archivo: " + error.message
        });
    }

    if (
        error.message === "El formato del archivo no está permitido" ||
        error.message === "Campo de archivo no permitido"
    ) {

        return res.status(400).json({
            error: error.message
        });
    }

    return res.status(500).json({
        error: "Ocurrió un error inesperado en el servidor."
    });
});


// ========================================
// API: ELIMINAR UNA SEÑAL ECG
// ========================================

app.delete(
    "/api/ecg/:id",
    soloMedico,
    async (req, res) => {

        try {

            const idECG = Number(req.params.id);

            if (!Number.isSafeInteger(idECG) || idECG < 1) {
                return res.status(400).json({
                    error: "Identificador de ECG no válido."
                });
            }

            // 1. Buscar la señal y comprobar que
            // pertenece a un paciente del usuario.

            const sqlBuscar = `
                SELECT
                    s.archivo_ecg,
                    s.archivo_dat

                FROM senales_ecg AS s

                INNER JOIN pacientes AS p
                    ON p.id = s.paciente_id

                WHERE s.id = ?
                AND p.usuario_id = ?

                LIMIT 1
            `;

            const registros = await new Promise(
                (resolve, reject) => {

                    conexion.query(
                        sqlBuscar,
                        [
                            idECG,
                            req.usuario.id
                        ],
                        (error, resultados) => {

                            if (error) return reject(error);

                            resolve(resultados);
                        }
                    );

                }
            );

            if (registros.length === 0) {
                return res.status(404).json({
                    error: "No se encontró la señal ECG o no tienes permiso para eliminarla."
                });
            }

            const registro = registros[0];

            // 2. Eliminar el registro de MySQL,
            // verificando nuevamente su propietario.

            const sqlEliminar = `
                DELETE s

                FROM senales_ecg AS s

                INNER JOIN pacientes AS p
                    ON p.id = s.paciente_id

                WHERE s.id = ?
                AND p.usuario_id = ?
            `;

            const resultado = await new Promise(
                (resolve, reject) => {

                    conexion.query(
                        sqlEliminar,
                        [
                            idECG,
                            req.usuario.id
                        ],
                        (error, resultado) => {

                            if (error) return reject(error);

                            resolve(resultado);
                        }
                    );

                }
            );

            if (resultado.affectedRows === 0) {
                return res.status(404).json({
                    error: "La señal ECG ya no existe."
                });
            }


 // ========================================
 // REINICIAR AUTO_INCREMENT SI NO HAY SEÑALES
 // ========================================

const conteo = await new Promise((resolve, reject) => {

    conexion.query(
        "SELECT COUNT(*) AS total FROM senales_ecg",
        (error, resultados) => {

            if (error) return reject(error);

            resolve(resultados);
        }
    );

});

// Si la tabla quedó completamente vacía,
// el siguiente registro comenzará desde ID 1.

if (Number(conteo[0].total) === 0) {

    await new Promise((resolve, reject) => {

        conexion.query(
            "ALTER TABLE senales_ecg AUTO_INCREMENT = 1",
            (error) => {

                if (error) return reject(error);

                resolve();
            }
        );

    });

}


            // 3. Eliminar los archivos físicos .hea y .dat.

            const archivos = [
                registro.archivo_ecg,
                registro.archivo_dat
            ];

            for (const archivo of new Set(archivos)) {

                if (
                    typeof archivo !== "string" ||
                    !/^[a-zA-Z0-9._-]+\.(hea|dat)$/i.test(archivo)
                ) {
                    continue;
                }

                try {

                    await fs.promises.unlink(
                        path.join(carpetaECG, archivo)
                    );

                } catch (error) {

                    if (error.code !== "ENOENT") {
                        console.error(
                            "Error al eliminar archivo ECG:",
                            archivo,
                            error
                        );
                    }
                }
            }

            return res.json({
                success: true,
                mensaje: "Señal ECG eliminada correctamente."
            });

        } catch (error) {

            console.error(
                "Error al eliminar señal ECG:",
                error
            );

            return res.status(500).json({
                error: "No fue posible eliminar la señal ECG."
            });

        }

    }
);


// ========================================
// INICIAR SERVIDOR HTTP + WEBSOCKETS
// ========================================

async function iniciarServidor() {
    await conexion.cuentas.query("SELECT invitacion_hash, invitacion_vence FROM usuarios LIMIT 0");
    await conexion.cuentas.query("SELECT cuenta_usuario_id FROM pacientes LIMIT 0");
    servidor.listen(PORT, () => {
        console.log(`Servidor ejecutándose en http://localhost:${PORT}`);
        console.log("WebSockets ECG habilitados.");
    });
}

iniciarServidor().catch(async error => {
    if (error.code === "ER_BAD_FIELD_ERROR") {
        console.error("Aplica primero la migración: node scripts/mysql-usuarios.js migrate");
    } else {
        console.error("No se pudo iniciar el servidor:", error.code || error.message);
    }
    process.exitCode = 1;
    conexion.end();
    await conexion.cuentas.end();
});
