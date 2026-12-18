package com.example.scaffy.mcp.security;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.service.McpIdentityService;
import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import lombok.RequiredArgsConstructor;
import org.springframework.security.core.Authentication;
import org.springframework.security.core.context.SecurityContextHolder;
import org.springframework.security.oauth2.jwt.Jwt;
import org.springframework.security.oauth2.server.resource.authentication.JwtAuthenticationToken;
import org.springframework.web.filter.OncePerRequestFilter;

import java.io.IOException;
import java.util.*;

/**
 * Runs after OAuth2 JWT validation on /mcp.
 * Resolves the verified (iss, sub) pair to an active Scaffy user via mcp_identity_links
 * and attaches an immutable McpCallerContext to the request.
 */
@RequiredArgsConstructor
public class McpIdentityResolutionFilter extends OncePerRequestFilter {

    private final McpIdentityService identityService;
    private final McpProperties properties;

    @Override
    protected boolean shouldNotFilter(HttpServletRequest request) {
        String path = request.getRequestURI();
        return !path.equals(properties.getEndpoint()) && !path.startsWith(properties.getEndpoint() + "/");
    }

    @Override
    protected void doFilterInternal(
            HttpServletRequest request,
            HttpServletResponse response,
            FilterChain filterChain) throws ServletException, IOException {
        Authentication auth = SecurityContextHolder.getContext().getAuthentication();
        if (!(auth instanceof JwtAuthenticationToken jwtAuth)) {
            filterChain.doFilter(request, response);
            return;
        }

        Jwt jwt = jwtAuth.getToken();
        String issuer = jwt.getIssuer() != null ? jwt.getIssuer().toString() : jwt.getClaimAsString("iss");
        String subject = jwt.getSubject();
        Optional<UUID> userId = identityService.resolveActiveUserId(issuer, subject);

        if (userId.isEmpty()) {
            String metadataUrl = stripTrailingSlash(properties.getPublicBaseUri())
                    + "/.well-known/oauth-protected-resource";
            response.setHeader("WWW-Authenticate",
                    "Bearer resource_metadata=\"" + metadataUrl
                            + "\", error=\"invalid_token\", error_description=\"External identity is not linked or has been revoked\"");
            response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
            response.setContentType("application/json");
            response.getWriter().write("{\"error\":\"unlinked_identity\",\"message\":\"OAuth identity is not linked to an active Scaffy account.\"}");
            return;
        }

        String clientId = jwt.getClaimAsString("client_id");
        if (clientId == null || clientId.isBlank()) {
            clientId = jwt.getClaimAsString("azp");
        }
        if (clientId == null || clientId.isBlank()) {
            clientId = "unknown-client";
        }

        Set<String> scopes = extractScopes(jwt);
        String requestId = "req-" + UUID.randomUUID().toString().substring(0, 12);
        McpCallerContext caller = new McpCallerContext(userId.get(), clientId, issuer, subject, scopes, requestId);
        request.setAttribute(McpCallerContext.TRANSPORT_CONTEXT_KEY, caller);
        filterChain.doFilter(request, response);
    }

    private Set<String> extractScopes(Jwt jwt) {
        Set<String> scopes = new HashSet<>();
        Object scopeClaim = jwt.getClaims().get("scope");
        if (scopeClaim instanceof String s) {
            for (String part : s.trim().split("\\s+")) {
                if (!part.isBlank()) scopes.add(part);
            }
        } else if (scopeClaim instanceof Collection<?> col) {
            for (Object item : col) {
                if (item != null && !item.toString().isBlank()) scopes.add(item.toString().trim());
            }
        }
        Object scpClaim = jwt.getClaims().get("scp");
        if (scpClaim instanceof Collection<?> col) {
            for (Object item : col) {
                if (item != null && !item.toString().isBlank()) scopes.add(item.toString().trim());
            }
        } else if (scpClaim instanceof String s) {
            for (String part : s.trim().split("\\s+")) {
                if (!part.isBlank()) scopes.add(part);
            }
        }
        return scopes;
    }

    private static String stripTrailingSlash(String uri) {
        if (uri == null) return "";
        return uri.endsWith("/") ? uri.substring(0, uri.length() - 1) : uri;
    }
}
