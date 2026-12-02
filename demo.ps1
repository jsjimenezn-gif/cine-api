# Recorrido de ejemplo por la API (requiere el servidor en marcha: npm start)
$api = 'http://localhost:3000'
$json = 'application/json; charset=utf-8'

function Show-Step($title) { Write-Host ''; Write-Host "=== $title ===" -ForegroundColor Cyan }

Show-Step '1. Registrarse como usuario nuevo'
$email = "ana$(Get-Random)@ejemplo.com"
$reg = Invoke-RestMethod -Method Post "$api/auth/register" -ContentType $json `
  -Body (@{ name = 'Ana'; email = $email; password = 'secreto123' } | ConvertTo-Json)
"Usuario: $($reg.user.email)  rol: $($reg.user.role)"

Show-Step '2. Iniciar sesion (devuelve un token)'
$login = Invoke-RestMethod -Method Post "$api/auth/login" -ContentType $json `
  -Body (@{ email = $email; password = 'secreto123' } | ConvertTo-Json)
$token = $login.token
$auth = @{ Authorization = "Bearer $token" }
"Token: $($token.Substring(0, 40))..."

Show-Step '3. Cartelera de manana'
$date = (Get-Date).ToUniversalTime().AddDays(1).ToString('yyyy-MM-dd')
$cartelera = Invoke-RestMethod "$api/showtimes?date=$date"
foreach ($m in $cartelera.movies) {
  $horarios = ($m.showtimes | ForEach-Object { "id $($_.id) a las $($_.startsAt.Substring(11,5)) UTC ($($_.availableSeats) libres)" }) -join ' | '
  "$($m.title) [$($m.durationMinutes) min]: $horarios"
}

Show-Step '4. Asientos de la primera funcion'
$funcion = $cartelera.movies[0].showtimes[0]
$mapa = Invoke-RestMethod "$api/showtimes/$($funcion.id)/seats"
foreach ($fila in $mapa.rows) {
  ($fila.row + '  ') + (($fila.seats | ForEach-Object { if ($_.available) { '[ ]' } else { '[X]' } }) -join '')
}
$libres = @($mapa.rows | ForEach-Object { $_.seats } | Where-Object { $_.available } | Select-Object -First 2)

Show-Step "5. Reservar $($libres[0].label) y $($libres[1].label)"
$res = Invoke-RestMethod -Method Post "$api/reservations" -Headers $auth -ContentType $json `
  -Body (@{ showtimeId = $funcion.id; seatIds = @($libres.id) } | ConvertTo-Json)
"Reserva $($res.reservation.id): $($res.reservation.movie.title), asientos $(($res.reservation.seats.label) -join ', '), total $($res.reservation.totalCents / 100)"

Show-Step '6. Intentar reservar el mismo asiento otra vez'
try {
  Invoke-RestMethod -Method Post "$api/reservations" -Headers $auth -ContentType $json `
    -Body (@{ showtimeId = $funcion.id; seatIds = @($libres[0].id) } | ConvertTo-Json) | Out-Null
} catch {
  "Rechazado: $($_.ErrorDetails.Message)"
}

Show-Step '7. Mis reservas'
(Invoke-RestMethod "$api/reservations" -Headers $auth).reservations |
  ForEach-Object { "Reserva $($_.id) - $($_.movie.title) - $($_.status) - $(($_.seats.label) -join ', ')" }

Show-Step '8. Como administrador: resumen de ingresos'
$admin = Invoke-RestMethod -Method Post "$api/auth/login" -ContentType $json `
  -Body (@{ email = 'admin@cine.local'; password = 'Admin12345' } | ConvertTo-Json)
$sum = Invoke-RestMethod "$api/admin/reports/summary" -Headers @{ Authorization = "Bearer $($admin.token)" }
"Funciones: $($sum.totals.showtimes)  Vendidos: $($sum.totals.seatsSold)/$($sum.totals.capacity)  Ocupacion: $($sum.totals.occupancyPct)%  Ingresos: $($sum.totals.revenueCents / 100)"
