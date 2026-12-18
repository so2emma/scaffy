package com.example.scaffy.mcp.security;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.service.McpIdentityService;
import jakarta.servlet.http.HttpServletResponse;
import org.springframework.boot.autoconfigure.condition.ConditionalOnMissingBean;
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.core.annotation.Order;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configurers.AbstractHttpConfigurer;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.oauth2.core.DelegatingOAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2Error;
import org.springframework.security.oauth2.core.OAuth2TokenValidator;
import org.springframework.security.oauth2.core.OAuth2TokenValidatorResult;
import org.springframework.security.oauth2.jwt.*;
import org.springframework.security.oauth2.server.resource.web.authentication.BearerTokenAuthenticationFilter;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.web.cors.CorsConfiguration;
import org.springframework.web.cors.CorsConfigurationSource;
import org.springframework.web.cors.UrlBasedCorsConfigurationSource;

import java.util.List;

@Configuration
@ConditionalOnProperty(prefix = "scaffy.mcp", name = "enabled", havingValue = "true")
public class McpSecurityConfig {

    @Bean
    @Order(1)
    public SecurityFilterChain mcpSecurityFilterChain(
            HttpSecurity http,
            McpProperties properties,
            JwtDecoder mcpJwtDecoder,
            McpIdentityService identityService) throws Exception {
        String endpoint = properties.getEndpoint();
        String metadataUrl = stripTrailingSlash(properties.getPublicBaseUri())
                + "/.well-known/oauth-protected-resource";

        McpIdentityResolutionFilter identityResolutionFilter =
                new McpIdentityResolutionFilter(identityService, properties);

        http
            .securityMatcher(
                    endpoint,
                    endpoint + "/**",
                    "/.well-known/oauth-protected-resource",
                    "/.well-known/oauth-protected-resource/**"
            )
            .csrf(AbstractHttpConfigurer::disable)
            .cors(cors -> cors.configurationSource(mcpCorsConfigurationSource(properties)))
            .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                .requestMatchers(
                        "/.well-known/oauth-protected-resource",
                        "/.well-known/oauth-protected-resource/**"
                ).permitAll()
                .anyRequest().authenticated()
            )
            .oauth2ResourceServer(oauth2 -> oauth2
                .jwt(jwt -> jwt.decoder(mcpJwtDecoder))
                .authenticationEntryPoint((request, response, authException) -> {
                    response.setHeader("WWW-Authenticate",
                            "Bearer resource_metadata=\"" + metadataUrl + "\"");
                    response.setStatus(HttpServletResponse.SC_UNAUTHORIZED);
                    response.setContentType("application/json");
                    response.getWriter().write("{\"error\":\"unauthorized\",\"message\":\"Valid OAuth 2.0 Bearer token required.\"}");
                })
            )
            .addFilterAfter(identityResolutionFilter, BearerTokenAuthenticationFilter.class);

        return http.build();
    }

    @Bean
    @ConditionalOnMissingBean(name = "mcpJwtDecoder")
    public JwtDecoder mcpJwtDecoder(McpProperties properties) {
        String jwkSetUri = properties.getOauth().getJwkSetUri();
        String issuer = properties.getOauth().getIssuer();
        NimbusJwtDecoder decoder;
        if (jwkSetUri != null && !jwkSetUri.isBlank()) {
            decoder = NimbusJwtDecoder.withJwkSetUri(jwkSetUri).build();
        } else if (issuer != null && !issuer.isBlank()) {
            decoder = JwtDecoders.fromIssuerLocation(issuer);
        } else {
            throw new IllegalStateException("scaffy.mcp.oauth.issuer or scaffy.mcp.oauth.jwk-set-uri must be configured when MCP is enabled");
        }
        decoder.setJwtValidator(buildTokenValidator(properties));
        return decoder;
    }

    public static OAuth2TokenValidator<Jwt> buildTokenValidator(McpProperties properties) {
        String expectedIssuer = properties.getOauth().getIssuer();
        String expectedAudience = properties.getOauth().getAudience();

        OAuth2TokenValidator<Jwt> withIssuer = JwtValidators.createDefaultWithIssuer(expectedIssuer);
        OAuth2TokenValidator<Jwt> audienceValidator = token -> {
            List<String> audiences = token.getAudience();
            if (audiences != null && audiences.contains(expectedAudience)) {
                return OAuth2TokenValidatorResult.success();
            }
            return OAuth2TokenValidatorResult.failure(
                    new OAuth2Error("invalid_token", "Token audience does not match this MCP resource.", null));
        };
        return new DelegatingOAuth2TokenValidator<>(withIssuer, audienceValidator);
    }

    private CorsConfigurationSource mcpCorsConfigurationSource(McpProperties properties) {
        CorsConfiguration config = new CorsConfiguration();
        config.setAllowedOrigins(properties.getAllowedOrigins());
        config.setAllowedMethods(List.of("GET", "POST", "DELETE", "OPTIONS"));
        config.setAllowedHeaders(List.of("Authorization", "Content-Type", "Accept", "Mcp-Session-Id", "MCP-Protocol-Version", "Last-Event-ID"));
        config.setExposedHeaders(List.of("Mcp-Session-Id", "WWW-Authenticate"));
        config.setAllowCredentials(false);
        UrlBasedCorsConfigurationSource source = new UrlBasedCorsConfigurationSource();
        source.registerCorsConfiguration("/**", config);
        return source;
    }

    private static String stripTrailingSlash(String uri) {
        if (uri == null) return "";
        return uri.endsWith("/") ? uri.substring(0, uri.length() - 1) : uri;
    }
}
