# ==========================================
# Production Profile (PostgreSQL)
# Activate with: --spring.profiles.active=prod
# ==========================================

# PostgreSQL database configuration
# All credentials are provided via environment variables - no secrets in code!
spring.datasource.url=${'$'}{DB_URL:jdbc:postgresql://localhost:5432/${projectName?lower_case}_db}
spring.datasource.username=${'$'}{DB_USERNAME:postgres}
spring.datasource.password=${'$'}{DB_PASSWORD}
spring.datasource.driver-class-name=org.postgresql.Driver

# JPA and Hibernate configuration for production
spring.jpa.database-platform=org.hibernate.dialect.PostgreSQLDialect
<#if flywayMigration?? && flywayMigration>
# With Flyway enabled, use 'validate' to ensure schema matches migrations
spring.jpa.hibernate.ddl-auto=validate
<#else>
# Without Flyway, use 'none' in production - manage schema manually
spring.jpa.hibernate.ddl-auto=none
</#if>
# Disable SQL logging in production for performance
spring.jpa.show-sql=false
spring.jpa.properties.hibernate.format_sql=false

# H2 console disabled in production
spring.h2.console.enabled=false

# Flyway configuration for production
spring.flyway.enabled=<#if flywayMigration?? && flywayMigration>true<#else>false</#if>
spring.flyway.baseline-on-migrate=true
<#if flywayMigration?? && flywayMigration>
# PostgreSQL-specific Flyway settings
spring.flyway.locations=classpath:db/migration
spring.flyway.schemas=public
</#if>

# Production-specific settings
server.error.include-message=never
server.error.include-stacktrace=never
