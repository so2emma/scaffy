# Fly.io deployment configuration for ${projectName}
# See https://fly.io/docs/reference/configuration/ for full documentation

app = "YOUR_APP_NAME"  # REQUIRED: Replace with your Fly.io app name
primary_region = "iad"  # Change to your preferred region

[build]

[http_service]
  internal_port = 8080
  force_https = true
  auto_stop_machines = true
  auto_start_machines = true
  min_machines_running = 0
  processes = ["app"]

[env]
  # Spring Boot production profile
  SPRING_PROFILES_ACTIVE = "prod"
  # JVM options for container
  JAVA_OPTS = "-XX:MaxRAMPercentage=75.0"

[[vm]]
  cpu_kind = "shared"
  cpus = 1
  memory_mb = 512

# PostgreSQL connection - secrets managed via `fly secrets set`
# Required secrets:
#   DB_URL - PostgreSQL connection URL (provided by Fly Postgres)
#   DB_USERNAME - Database username
#   DB_PASSWORD - Database password
#
# To provision Fly Postgres:
#   fly postgres create --name ${projectNameSnake}-db
#   fly postgres attach ${projectNameSnake}-db
#
# Fly will automatically inject DATABASE_URL; map it to Spring Boot's expected env vars
# in your deployment script or use the connection string directly.
