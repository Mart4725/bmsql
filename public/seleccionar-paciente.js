async function cargarListaPacientes(textoAccion) {
    const mensaje = document.getElementById("mensaje");
    mensaje.textContent = "Cargando pacientes...";

    const respuesta = await fetch("/api/pacientes");
    if (respuesta.status === 401) {
        window.location.href = "/";
        return;
    }
    if (!respuesta.ok) {
        throw new Error("No fue posible cargar la lista de pacientes.");
    }

    const pacientes = await respuesta.json();
    const lista = document.getElementById("listaPacientes");
    if (pacientes.length === 0) {
        const celda = lista.insertRow().insertCell();
        celda.colSpan = 3;
        celda.textContent = "Todavía no hay pacientes registrados.";
    }

    for (const paciente of pacientes) {
        const fila = lista.insertRow();
        fila.insertCell().textContent = paciente.nombre;
        fila.insertCell().textContent = paciente.id;

        const enlace = document.createElement("a");
        enlace.href = "?id=" + encodeURIComponent(paciente.id);
        enlace.textContent = textoAccion;
        enlace.setAttribute("aria-label", textoAccion + " de " + paciente.nombre);
        fila.insertCell().appendChild(enlace);
    }
    document.getElementById("tablaPacientes").hidden = false;
    mensaje.textContent = "";
}
