package com.example.scaffy.controller;

import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.autoconfigure.web.servlet.AutoConfigureMockMvc;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.http.MediaType;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.transaction.annotation.Transactional;

import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.jsonPath;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

@SpringBootTest
@AutoConfigureMockMvc
@Transactional
class AuthControllerTest {
    @Autowired private MockMvc mvc;

    @Test
    void displayUsernameIsDistinctFromLoginEmail() throws Exception {
        mvc.perform(post("/api/auth/register").contentType(MediaType.APPLICATION_JSON).content("""
                {"email":"profile-test@example.com","username":"profile-test","password":"test-password"}
                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("profile-test"));

        var session = mvc.perform(post("/api/auth/login").contentType(MediaType.APPLICATION_JSON).content("""
                {"email":"profile-test@example.com","password":"test-password"}
                """))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("profile-test"))
                .andReturn().getResponse().getCookie("scaffy_token");

        mvc.perform(get("/api/auth/me").cookie(session))
                .andExpect(status().isOk())
                .andExpect(jsonPath("$.username").value("profile-test"))
                .andExpect(jsonPath("$.email").value("profile-test@example.com"));
    }
}
