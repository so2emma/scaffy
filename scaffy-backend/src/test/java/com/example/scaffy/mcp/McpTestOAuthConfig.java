package com.example.scaffy.mcp;

import com.example.scaffy.mcp.config.McpProperties;
import com.example.scaffy.mcp.security.McpSecurityConfig;
import com.nimbusds.jose.JOSEException;
import com.nimbusds.jose.JWSAlgorithm;
import com.nimbusds.jose.JWSHeader;
import com.nimbusds.jose.crypto.RSASSASigner;
import com.nimbusds.jwt.JWTClaimsSet;
import com.nimbusds.jwt.SignedJWT;
import org.springframework.boot.test.context.TestConfiguration;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Primary;
import org.springframework.security.oauth2.jwt.JwtDecoder;
import org.springframework.security.oauth2.jwt.NimbusJwtDecoder;

import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.interfaces.RSAPrivateKey;
import java.security.interfaces.RSAPublicKey;
import java.time.Instant;
import java.util.Date;
import java.util.List;

/**
 * Isolated RSA-256 OAuth2 test token issuer and JwtDecoder for MCP integration tests.
 */
@TestConfiguration
public class McpTestOAuthConfig {

    public static final String TEST_ISSUER = "https://oauth.test.scaffy.local";
    public static final String TEST_AUDIENCE = "https://scaffy.test.local/mcp";

    private static final KeyPair KEY_PAIR = generateKeyPair();

    private static KeyPair generateKeyPair() {
        try {
            KeyPairGenerator kpg = KeyPairGenerator.getInstance("RSA");
            kpg.initialize(2048);
            return kpg.generateKeyPair();
        } catch (Exception e) {
            throw new IllegalStateException("Failed to generate test RSA keypair", e);
        }
    }

    @Bean(name = "mcpJwtDecoder")
    @Primary
    public JwtDecoder testMcpJwtDecoder(McpProperties properties) {
        NimbusJwtDecoder decoder = NimbusJwtDecoder.withPublicKey((RSAPublicKey) KEY_PAIR.getPublic()).build();
        decoder.setJwtValidator(McpSecurityConfig.buildTokenValidator(properties));
        return decoder;
    }

    public static String mintToken(String subject, String clientId, List<String> scopes) {
        return mintToken(TEST_ISSUER, TEST_AUDIENCE, subject, clientId, scopes, Instant.now().plusSeconds(3600));
    }

    public static String mintToken(
            String issuer,
            String audience,
            String subject,
            String clientId,
            List<String> scopes,
            Instant expiresAt) {
        try {
            JWTClaimsSet claims = new JWTClaimsSet.Builder()
                    .issuer(issuer)
                    .audience(audience)
                    .subject(subject)
                    .claim("client_id", clientId)
                    .claim("scope", String.join(" ", scopes))
                    .issueTime(Date.from(Instant.now().minusSeconds(5)))
                    .expirationTime(Date.from(expiresAt))
                    .build();
            SignedJWT jwt = new SignedJWT(new JWSHeader(JWSAlgorithm.RS256), claims);
            jwt.sign(new RSASSASigner((RSAPrivateKey) KEY_PAIR.getPrivate()));
            return jwt.serialize();
        } catch (JOSEException e) {
            throw new IllegalStateException("Failed to sign test JWT", e);
        }
    }
}
