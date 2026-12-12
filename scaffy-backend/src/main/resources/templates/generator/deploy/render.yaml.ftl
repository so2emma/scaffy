# Render deployment configuration for ${projectName}
# See https://render.com/docs/blueprint-spec for full documentation

services:
  # PostgreSQL database
  - type: pserv
    name: ${projectNameSnake}-db
    plan: starter  # Change to 'standard' or higher for production
    region: oregon  # Change to your preferred region
    ipAllowList: []  # Empty = allow connections from Render services only
    
  # Spring Boot application
  - type: web
    name: ${projectName}
    runtime: docker
    region: oregon  # Must match database region for best performance
    plan: starter  # Change to 'standard' or higher for production
    branch: main  # Deploy from this Git branch
    healthCheckPath: /actuator/health
    envVars:
      - key: SPRING_PROFILES_ACTIVE
        value: prod
      - key: DB_URL
        fromDatabase:
          name: ${projectNameSnake}-db
          property: connectionString
      - key: DB_USERNAME
        fromDatabase:
          name: ${projectNameSnake}-db
          property: user
      - key: DB_PASSWORD
        fromDatabase:
          name: ${projectNameSnake}-db
          property: password
      - key: JAVA_OPTS
        value: "-XX:MaxRAMPercentage=75.0"

# Note: Render uses render.yaml in the repo root for Infrastructure as Code.
# You can also configure services manually via the Render Dashboard.
# 
# To deploy:
# 1. Push this file to your Git repository
# 2. In Render Dashboard, create a new Blueprint
# 3. Connect your Git repository
# 4. Render will automatically create and deploy all services defined above
