package com.example.scaffy.service;

import com.example.scaffy.model.FeatureDescriptor;
import com.example.scaffy.service.addon.AdminPanelAddon;
import com.example.scaffy.service.addon.AuthRolesAddon;
import com.example.scaffy.service.impl.SpringBootCodeGenerator;
import org.junit.jupiter.api.Test;

import java.util.List;

import static org.junit.jupiter.api.Assertions.*;

/**
 * Unit test verifying that auth/admin features are properly advertised to the UI.
 */
public class FeatureAdvertisementTest {

    @Test
    public void testAuthRolesFeatureIsAdvertised() {
        AuthRolesAddon addon = new AuthRolesAddon();
        
        assertEquals("authRoles", addon.id());
        assertTrue(addon.appliesTo("SPRING_BOOT"));
        assertFalse(addon.appliesTo("EXPRESS"));
        
        List<FeatureDescriptor> features = addon.features();
        assertEquals(1, features.size());
        
        FeatureDescriptor feature = features.get(0);
        assertEquals("authRoles", feature.id());
        assertEquals("Authentication & Roles", feature.label());
        assertTrue(feature.description().contains("JWT"));
        assertFalse(feature.enabledByDefault());
    }

    @Test
    public void testAdminPanelFeatureIsAdvertised() {
        AdminPanelAddon addon = new AdminPanelAddon();
        
        assertEquals("adminPanel", addon.id());
        assertTrue(addon.appliesTo("SPRING_BOOT"));
        
        List<FeatureDescriptor> features = addon.features();
        assertEquals(1, features.size());
        
        FeatureDescriptor feature = features.get(0);
        assertEquals("adminPanel", feature.id());
        assertEquals("Admin Panel", feature.label());
        assertTrue(feature.description().contains("CRUD"));
        assertTrue(feature.description().contains("authRoles"));
        assertFalse(feature.enabledByDefault());
    }

    @Test
    public void testFeaturesAppearInSpringBootGenerator() {
        List<GeneratorAddon> addons = List.of(new AuthRolesAddon(), new AdminPanelAddon());
        SpringBootCodeGenerator generator = new SpringBootCodeGenerator(addons);
        
        List<FeatureDescriptor> allFeatures = generator.getAvailableFeatures();
        
        // Should have base features + addon features
        assertTrue(allFeatures.size() >= 6, "Should have at least 6 features (4 base + 2 addons)");
        
        // Verify authRoles appears
        FeatureDescriptor authRoles = allFeatures.stream()
                .filter(f -> "authRoles".equals(f.id()))
                .findFirst()
                .orElse(null);
        assertNotNull(authRoles, "authRoles feature should be present");
        assertEquals("Authentication & Roles", authRoles.label());
        
        // Verify adminPanel appears
        FeatureDescriptor adminPanel = allFeatures.stream()
                .filter(f -> "adminPanel".equals(f.id()))
                .findFirst()
                .orElse(null);
        assertNotNull(adminPanel, "adminPanel feature should be present");
        assertEquals("Admin Panel", adminPanel.label());
    }

    @Test
    public void testAddonOrdering() {
        AuthRolesAddon authAddon = new AuthRolesAddon();
        AdminPanelAddon adminAddon = new AdminPanelAddon();
        
        // Auth should run before admin (lower order value)
        assertTrue(authAddon.order() < adminAddon.order(), 
                "AuthRolesAddon should have lower order than AdminPanelAddon");
    }
}
