package ${basePackage}.auth.config;

import ${basePackage}.auth.security.CustomUserDetailsService;
import ${basePackage}.auth.security.JwtAuthenticationFilter;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.http.HttpMethod;
import org.springframework.security.authentication.AuthenticationManager;
import org.springframework.security.authentication.dao.DaoAuthenticationProvider;
import org.springframework.security.config.annotation.authentication.configuration.AuthenticationConfiguration;
import org.springframework.security.config.annotation.method.configuration.EnableMethodSecurity;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.annotation.web.configuration.EnableWebSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.SecurityFilterChain;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;

@Configuration
@EnableWebSecurity
@EnableMethodSecurity
public class SecurityConfig {

    @Autowired
    private CustomUserDetailsService customUserDetailsService;

    @Autowired
    private JwtAuthenticationFilter jwtAuthenticationFilter;

    @Bean
    public PasswordEncoder passwordEncoder() {
        return new BCryptPasswordEncoder();
    }

    @Bean
    public DaoAuthenticationProvider authenticationProvider() {
        DaoAuthenticationProvider authProvider = new DaoAuthenticationProvider();
        authProvider.setUserDetailsService(customUserDetailsService);
        authProvider.setPasswordEncoder(passwordEncoder());
        return authProvider;
    }

    @Bean
    public AuthenticationManager authenticationManager(AuthenticationConfiguration authConfig) throws Exception {
        return authConfig.getAuthenticationManager();
    }

    @Bean
    public SecurityFilterChain filterChain(HttpSecurity http) throws Exception {
        http
            .csrf(csrf -> csrf.disable())
            .sessionManagement(session -> session.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
            .authorizeHttpRequests(auth -> auth
                // Public endpoints: auth, h2-console, swagger
                .requestMatchers("/api/auth/**").permitAll()
                .requestMatchers("/h2-console/**").permitAll()
                .requestMatchers("/swagger-ui/**", "/v3/api-docs/**", "/swagger-ui.html").permitAll()
                // Admin-only endpoints
                .requestMatchers("/api/admin/**").hasRole("ADMIN")
<#if workflowBackgroundJobs?? && workflowBackgroundJobs>
                // Background workflow job management - ADMIN only
                .requestMatchers("/api/workflow-jobs/**").hasRole("ADMIN")
</#if>
<#if workflowSecretWebhookPaths?? && workflowSecretWebhookPaths?has_content>
                // Secret-verified workflow webhooks (authenticated via X-Webhook-Secret in controller)
<#list workflowSecretWebhookPaths as webhookPath>
                .requestMatchers("${webhookPath}").permitAll()
</#list>
</#if>
<#if workflowPublicWebhookPaths?? && workflowPublicWebhookPaths?has_content>
                // Public workflow webhooks (configure an X-Webhook-Secret before production)
<#list workflowPublicWebhookPaths as webhookPath>
                .requestMatchers("${webhookPath}").permitAll()
</#list>
</#if>
<#if hasWorkflowApis?? && hasWorkflowApis>
                // Workflow API triggers - require JWT authentication
                .requestMatchers("/api/workflows/**").authenticated()
</#if>
                // Entity CRUD endpoints - require authentication (USER or ADMIN)
<#list entityApiPaths as path>
                .requestMatchers("${path}").authenticated()
</#list>
                // All other requests require authentication
                .anyRequest().authenticated()
            )
            .authenticationProvider(authenticationProvider())
            .addFilterBefore(jwtAuthenticationFilter, UsernamePasswordAuthenticationFilter.class);

        // Allow H2 console in frames
        http.headers(headers -> headers.frameOptions(frame -> frame.sameOrigin()));

        return http.build();
    }
}
