# Checua Admin · Modo sin conexión para guías (fase 1)

## Alcance
- Ventas de snacks (Enclave; Taquilla 1 si el guía tiene permiso).
- Consumo operativo de snacks en los puntos habilitados.
- Disponible como PWA desde Android (Chrome) y iPhone (Safari).
- No se añadieron proveedores ni suscripciones de pago.

## Preparación, siempre con conexión
1. Iniciar sesión con el perfil de guía en el dispositivo que se usará.
2. En iPhone abrir Safari, Compartir → Añadir a pantalla de inicio. En Android usar Chrome → Instalar aplicación (o Añadir a pantalla de inicio).
3. Abrir **la aplicación instalada** con señal; volver a iniciar sesión si lo solicita (en iOS la app puede tener datos separados de Safari).
4. En la barra del perfil guía, pulsar **Preparar offline** y comprobar «Catálogos del Enclave preparados».
5. Verificar que se muestran productos, precios, medios de pago y existencias antes de salir hacia el enclave. Actualizar catálogos siempre que haya cambios de precios o inventario.

## Sin señal
- Abrir Ventas Enclave o Consumo operativo desde la PWA instalada.
- Guardar movimientos. La confirmación es **guardado en este dispositivo**, no una venta/consumo validado por Supabase.
- La barra muestra la cantidad pendiente. La disponibilidad local resta movimientos pendientes y en revisión para limitar sobreventas.
- No borrar datos del navegador, desinstalar la app, usar modo incógnito ni cambiar de celular mientras haya movimientos pendientes.

## Al recuperar la señal
- Abrir/volver a la PWA; el envío se intenta en el arranque, al recuperar conexión, al volver a primer plano y periódicamente mientras esté abierta.
- También hay un botón **Sincronizar ahora**.
- El identificador UUID asegura un único descuento por movimiento, aunque la confirmación de red se pierda y la app reintente.
- Supabase verifica permiso, stock, precios y pagos de nuevo. Si hay un conflicto, la operación queda en **revisión** y NO se aplica. El guía debe consultar con coordinación antes de reintentar.
- En iPhone no se garantiza la sincronización con la aplicación completamente cerrada. Si la sesión remota caduca durante la caminata, el guía puede continuar guardando movimientos localmente con su perfil previamente validado; deberá volver a identificarse con conexión antes de enviar los registros. El cierre automático por inactividad se posterga mientras el guía está sin señal, por lo que el teléfono debe tener bloqueo de pantalla.

## Pruebas recomendadas antes de producción (iOS + Android)
1. Con internet: instalar PWA, iniciar sesión, preparar catálogos y confirmar productos.
2. Activar modo avión y reiniciar la PWA: las pantallas deben cargar los catálogos guardados.
3. Registrar una venta en efectivo, otra dividida en dos medios y un consumo: verificar el contador de pendientes y el stock local ajustado.
4. Cerrar/reabrir la PWA: los pendientes deben persistir (si no se limpió almacenamiento).
5. Volver a conectar, abrir app y sincronizar: no debe duplicar ventas ni consumos y debe actualizar existencias.
6. Probar con falta de stock, precio modificado y permiso retirado: estado «en revisión», sin descuento adicional; atenderlo manualmente.
7. Hacer la misma prueba de sincronización desde dos pestañas: el UUID evita aplicar dos veces.
8. Revisar ventas, inventario y consumo en Página Admin tras la sincronización.

## Nota de seguridad
Los registros se almacenan por usuario con IndexedDB. El perfil offline se conserva un máximo de 24 horas desde su última validación con conexión, y los permisos se revalidan al sincronizar. **Todos** los movimientos se validan otra vez contra Supabase al sincronizar. Un teléfono compartido debe mantenerse protegido con bloqueo de pantalla. Las operaciones no sincronizadas son vulnerables si se borra el almacenamiento del dispositivo.

## Implantación
Esta función está en la rama `feat/guias-offline-snacks-phase1` y PR de pruebas. La base de datos ya tiene la RPC idempotente. No fusionar ni publicar hasta probar en teléfonos reales con modo avión.
