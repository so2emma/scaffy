# Deployment Guide

This project includes configuration for automated deployment to cloud platforms.

## Prerequisites

<#if hasDockerFile>
- **Docker** installed locally for building and testing container images
- **Dockerfile** and **docker-compose.yml** are included (from the `dockerFile` feature)
<#else>
- **Note**: This project was generated without Docker support. To build container images, enable the `dockerFile` feature when regenerating, or add a Dockerfile manually.
</#if>
<#if hasProdProfiles>
- **Production profile** is configured (from the `prodProfiles` feature)
- Uses PostgreSQL with environment-based configuration
</#if>
- **Git repository** with your code pushed to GitHub, GitLab, or Bitbucket

## CI/CD Pipeline

### GitHub Actions Workflows

1. **`.github/workflows/ci.yml`**<#if hasDockerFile> (from `dockerFile` feature)</#if>
   - Runs on every push and pull request
   - Builds and tests the application
   - <#if hasDockerFile>Builds Docker image<#else>*Note: Docker build step requires `dockerFile` feature*</#if>

2. **`.github/workflows/deploy.yml`** (from `deployPipeline` feature)
   - Runs on push to `main` branch or manual trigger
   - Builds, tests, and publishes Docker image to GitHub Container Registry
   - Optionally deploys to Fly.io or Render (commented out by default)

### Required GitHub Secrets

The deploy workflow uses GitHub's built-in `GITHUB_TOKEN` for pushing images to `ghcr.io`. No additional registry secrets needed for GitHub Container Registry.

**For deployment** (uncomment the relevant section in `deploy.yml` and set these):

- **Fly.io**: `FLY_API_TOKEN` (get from `fly auth token`)
- **Render**: `RENDER_DEPLOY_HOOK_URL` (from Render Dashboard → Service Settings → Deploy Hook)

## Deployment Targets

### Option 1: Fly.io

**Configuration**: `fly.toml`

**Setup Steps** (requires Fly CLI: `brew install flyctl` or see https://fly.io/docs/hands-on/install-flyctl/):

1. **Create Fly.io account** and login:
   ```bash
   fly auth signup
   # or
   fly auth login
   ```

2. **Edit `fly.toml`** and replace `YOUR_APP_NAME` with your desired app name (must be globally unique)

3. **Create and provision PostgreSQL database**:
   ```bash
   fly postgres create --name ${projectNameSnake}-db --region iad
   fly postgres attach ${projectNameSnake}-db --app YOUR_APP_NAME
   ```
   
   This automatically sets `DATABASE_URL` secret. <#if hasProdProfiles>The production profile expects `DB_URL`, `DB_USERNAME`, and `DB_PASSWORD`.<#else>Ensure your application reads the `DATABASE_URL` environment variable.</#if>

4. <#if hasProdProfiles>**Set production secrets** (Fly provides DATABASE_URL; map or extract credentials):
   ```bash
   # Option A: Parse DATABASE_URL and set individual vars
   fly secrets set DB_URL="jdbc:postgresql://YOUR_DB_HOST:5432/${projectNameSnake}_db" --app YOUR_APP_NAME
   fly secrets set DB_USERNAME="YOUR_DB_USER" --app YOUR_APP_NAME
   fly secrets set DB_PASSWORD="YOUR_DB_PASSWORD" --app YOUR_APP_NAME
   
   # Option B: Modify application-prod.properties to use DATABASE_URL directly
   ```
<#else>**Note**: Set any required environment variables via `fly secrets set KEY=value`
</#if>

5. **Launch the app**:
   ```bash
   fly launch  # Uses fly.toml for configuration
   ```

6. **Set up GitHub Actions** (for automatic deploys on push):
   ```bash
   fly tokens create deploy -x 999999h  # Create long-lived deploy token
   # Add the token as FLY_API_TOKEN secret in GitHub repo settings
   ```
   Then uncomment the Fly.io deployment section in `.github/workflows/deploy.yml`.

7. **Deploy manually** (or let GitHub Actions handle it):
   ```bash
   fly deploy
   ```

**Verify deployment**:
```bash
fly status
fly logs
fly open  # Opens your app in browser
```

---

### Option 2: Render

**Configuration**: `render.yaml`

**Setup Steps**:

1. **Create Render account**: https://dashboard.render.com/register

2. **Create a new Blueprint**:
   - Go to https://dashboard.render.com/blueprints
   - Click **New Blueprint Instance**
   - Connect your Git repository
   - Select the branch (default: `main`)

3. **Render reads `render.yaml`** and provisions:
   - PostgreSQL database (`${projectNameSnake}-db`)
   - Web service (your Spring Boot app)
   - Environment variables are automatically wired (DB_URL, DB_USERNAME, DB_PASSWORD from the database)

4. **Review and Create**:
   - Render shows a preview of services to be created
   - Click **Apply** to provision and deploy

5. **Automatic deployments**:
   - Render automatically redeploys on every push to `main` (or your configured branch)
   - No additional CI/CD setup needed

6. **(Optional) Set up Deploy Hook** for manual or custom triggers:
   - Go to Service Settings → Deploy Hook
   - Copy the webhook URL
   - Add it as `RENDER_DEPLOY_HOOK_URL` secret in GitHub
   - Uncomment the Render deployment section in `.github/workflows/deploy.yml`

**Verify deployment**:
- Check build logs in Render Dashboard
- Visit the URL provided by Render (e.g., `https://${projectNameSnake}.onrender.com`)

---

## Environment Variables Reference

<#if hasProdProfiles>
The **`prodProfiles`** feature configures the following environment variables (see `application-prod.properties`):

- **`DB_URL`**: JDBC connection string (e.g., `jdbc:postgresql://host:5432/${projectNameSnake}_db`)
- **`DB_USERNAME`**: Database username
- **`DB_PASSWORD`**: Database password
- **`SPRING_PROFILES_ACTIVE`**: Set to `prod` for production

Both Fly.io and Render configurations activate the `prod` profile and provide the required database credentials.
<#else>
**Note**: This project does not have the `prodProfiles` feature enabled. Ensure your `application.properties` reads credentials from environment variables, or enable `prodProfiles` when regenerating.
</#if>

---

## Testing Locally

<#if hasDockerFile>
### With Docker Compose

```bash
docker-compose up --build
```

This starts:
- Your application on http://localhost:8080
- PostgreSQL database on localhost:5432

### With Docker (image only)

```bash
docker build -t ${projectNameSnake}:latest .
docker run -p 8080:8080 \
  -e SPRING_DATASOURCE_URL="jdbc:postgresql://host.docker.internal:5432/${projectNameSnake}_db" \
  -e SPRING_DATASOURCE_USERNAME="postgres" \
  -e SPRING_DATASOURCE_PASSWORD="postgres" \
  ${projectNameSnake}:latest
```
<#else>
**Note**: Docker configuration not included. Enable the `dockerFile` feature when regenerating to get `Dockerfile` and `docker-compose.yml`.
</#if>

---

## Manual Steps Summary

Neither deployment is **fully** one-click; here's what requires human setup:

### Fly.io
- ✅ **Automated**: Image build and push via GitHub Actions
- ⚠️ **Manual**: Initial `fly launch`, creating Postgres DB, attaching it, setting secrets, obtaining deploy token
- ✅ **After setup**: Zero-touch deploys on every push to `main`

### Render
- ✅ **Automated**: Complete Infrastructure as Code via `render.yaml`
- ⚠️ **Manual**: One-time Blueprint creation and repository connection in Render Dashboard
- ✅ **After setup**: Zero-touch deploys on every push to `main`

**Recommendation**: Render has the lowest initial friction (Infrastructure as Code with minimal CLI steps). Fly.io offers more control and potentially better performance for global deployments.

---

## Troubleshooting

### Build fails in CI/CD
- Check that all tests pass locally: `mvn clean verify`
<#if hasDockerFile>
- Verify Dockerfile builds: `docker build -t test .`
</#if>

### Database connection errors
<#if hasProdProfiles>
- Ensure all three environment variables are set: `DB_URL`, `DB_USERNAME`, `DB_PASSWORD`
- Verify `SPRING_PROFILES_ACTIVE=prod` is set
</#if>
- Check database service is running and accessible
- Verify connection string format matches your DB provider

### Application doesn't start
- Check logs: `fly logs` (Fly.io) or Render Dashboard → Logs
- Verify Java version: This app requires Java 17
- Ensure sufficient memory: Default is 512MB; increase if needed

---

## Additional Resources

- [Fly.io Documentation](https://fly.io/docs/)
- [Render Documentation](https://render.com/docs)
- [GitHub Actions Documentation](https://docs.github.com/en/actions)
- [Spring Boot Production Deployment](https://docs.spring.io/spring-boot/docs/current/reference/html/deployment.html)
