<!DOCTYPE html>
<html lang="en">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>Admin Panel - ${projectName}</title>
    <style>
        * { margin: 0; padding: 0; box-sizing: border-box; }
        body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Arial, sans-serif; background: #f5f5f5; }
        .header { background: #2563eb; color: white; padding: 1rem 2rem; box-shadow: 0 2px 4px rgba(0,0,0,0.1); }
        .header h1 { font-size: 1.5rem; }
        .container { max-width: 1200px; margin: 2rem auto; padding: 0 1rem; }
        .auth-form { background: white; padding: 2rem; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); max-width: 400px; margin: 4rem auto; }
        .auth-form h2 { margin-bottom: 1.5rem; color: #1f2937; }
        .form-group { margin-bottom: 1rem; }
        .form-group label { display: block; margin-bottom: 0.5rem; font-weight: 500; color: #374151; }
        .form-group input { width: 100%; padding: 0.75rem; border: 1px solid #d1d5db; border-radius: 4px; font-size: 1rem; }
        .form-group input:focus { outline: none; border-color: #2563eb; }
        .btn { padding: 0.75rem 1.5rem; border: none; border-radius: 4px; font-size: 1rem; cursor: pointer; font-weight: 500; }
        .btn-primary { background: #2563eb; color: white; width: 100%; }
        .btn-primary:hover { background: #1d4ed8; }
        .btn-danger { background: #dc2626; color: white; }
        .btn-danger:hover { background: #b91c1c; }
        .btn-sm { padding: 0.5rem 1rem; font-size: 0.875rem; }
        .entity-selector { background: white; padding: 1.5rem; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); margin-bottom: 2rem; }
        .entity-selector h2 { margin-bottom: 1rem; color: #1f2937; }
        .entity-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 1rem; }
        .entity-card { padding: 1rem; border: 2px solid #e5e7eb; border-radius: 6px; cursor: pointer; transition: all 0.2s; }
        .entity-card:hover { border-color: #2563eb; background: #eff6ff; }
        .entity-card.active { border-color: #2563eb; background: #dbeafe; }
        .entity-card h3 { font-size: 1.125rem; color: #1f2937; margin-bottom: 0.25rem; }
        .entity-card p { font-size: 0.875rem; color: #6b7280; }
        .data-table { background: white; padding: 1.5rem; border-radius: 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); }
        .data-table h2 { margin-bottom: 1rem; color: #1f2937; }
        table { width: 100%; border-collapse: collapse; }
        th, td { padding: 0.75rem; text-align: left; border-bottom: 1px solid #e5e7eb; }
        th { background: #f9fafb; font-weight: 600; color: #374151; }
        tr:hover { background: #f9fafb; }
        .error { background: #fee2e2; color: #991b1b; padding: 1rem; border-radius: 4px; margin-bottom: 1rem; }
        .hidden { display: none; }
        .loading { text-align: center; padding: 2rem; color: #6b7280; }
        .user-info { display: flex; align-items: center; gap: 1rem; }
        .user-info span { color: white; }
        .logout-btn { background: #dc2626; color: white; padding: 0.5rem 1rem; border: none; border-radius: 4px; cursor: pointer; }
        .logout-btn:hover { background: #b91c1c; }
    </style>
</head>
<body>
    <div class="header">
        <div style="display: flex; justify-content: space-between; align-items: center; max-width: 1200px; margin: 0 auto;">
            <h1>Admin Panel - ${projectName}</h1>
            <div id="userInfo" class="user-info hidden">
                <span id="username"></span>
                <button class="logout-btn" onclick="logout()">Logout</button>
            </div>
        </div>
    </div>

    <!-- Login Form -->
    <div id="loginForm" class="auth-form">
        <h2>Admin Login</h2>
        <div id="loginError" class="error hidden"></div>
        <form onsubmit="login(event)">
            <div class="form-group">
                <label for="loginUsername">Username</label>
                <input type="text" id="loginUsername" required autocomplete="username" aria-label="Username">
            </div>
            <div class="form-group">
                <label for="loginPassword">Password</label>
                <input type="password" id="loginPassword" required autocomplete="current-password" aria-label="Password">
            </div>
            <button type="submit" class="btn btn-primary">Login</button>
        </form>
    </div>

    <!-- Admin Dashboard -->
    <div id="dashboard" class="hidden">
        <div class="container">
            <div class="entity-selector">
                <h2>Select Entity</h2>
                <div id="entityList" class="entity-list"></div>
            </div>

            <div id="dataTable" class="data-table hidden">
                <h2 id="entityTitle"></h2>
                <div id="errorMessage" class="error hidden"></div>
                <div id="loadingMessage" class="loading">Loading...</div>
                <table id="table" class="hidden">
                    <thead id="tableHead"></thead>
                    <tbody id="tableBody"></tbody>
                </table>
            </div>
        </div>
    </div>

    <script>
        let token = localStorage.getItem('adminToken');
        let entities = [];
        let currentEntity = null;

        // Check authentication on load
        if (token) {
            document.getElementById('loginForm').classList.add('hidden');
            document.getElementById('dashboard').classList.remove('hidden');
            document.getElementById('userInfo').classList.remove('hidden');
            document.getElementById('username').textContent = localStorage.getItem('adminUsername') || 'Admin';
            loadEntities();
        }

        async function login(event) {
            event.preventDefault();
            const username = document.getElementById('loginUsername').value;
            const password = document.getElementById('loginPassword').value;
            const errorDiv = document.getElementById('loginError');

            try {
                const response = await fetch('/api/auth/login', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ username, password })
                });

                if (!response.ok) {
                    throw new Error('Invalid credentials');
                }

                const data = await response.json();
                
                if (!data.roles.includes('ADMIN')) {
                    throw new Error('Access denied: ADMIN role required');
                }

                token = data.token;
                localStorage.setItem('adminToken', token);
                localStorage.setItem('adminUsername', data.username);

                document.getElementById('loginForm').classList.add('hidden');
                document.getElementById('dashboard').classList.remove('hidden');
                document.getElementById('userInfo').classList.remove('hidden');
                document.getElementById('username').textContent = data.username;
                errorDiv.classList.add('hidden');

                loadEntities();
            } catch (error) {
                errorDiv.textContent = error.message;
                errorDiv.classList.remove('hidden');
            }
        }

        function logout() {
            localStorage.removeItem('adminToken');
            localStorage.removeItem('adminUsername');
            token = null;
            document.getElementById('loginForm').classList.remove('hidden');
            document.getElementById('dashboard').classList.add('hidden');
            document.getElementById('userInfo').classList.add('hidden');
            document.getElementById('loginUsername').value = '';
            document.getElementById('loginPassword').value = '';
        }

        async function loadEntities() {
            try {
                const response = await fetch('/api/admin/entities', {
                    headers: { 'Authorization': 'Bearer ' + token }
                });

                if (!response.ok) throw new Error('Failed to load entities');

                entities = await response.json();
                renderEntityList();
            } catch (error) {
                console.error('Error loading entities:', error);
                if (error.message.includes('401') || error.message.includes('403')) {
                    logout();
                }
            }
        }

        function renderEntityList() {
            const container = document.getElementById('entityList');
            container.innerHTML = entities.map(entity => {
                const escapedName = escapeHtml(entity.name);
                const escapedTable = escapeHtml(entity.tableName);
                return `
                    <div class="entity-card" onclick="selectEntity('` + escapeHtml(entity.apiPath) + `')" 
                         role="button" tabindex="0" onkeypress="if(event.key==='Enter')selectEntity('` + escapeHtml(entity.apiPath) + `')">
                        <h3>` + escapedName + `</h3>
                        <p>` + escapedTable + `</p>
                    </div>
                `;
            }).join('');
        }

        async function selectEntity(apiPath) {
            currentEntity = entities.find(e => e.apiPath === apiPath);
            if (!currentEntity) return;

            // Update active state
            document.querySelectorAll('.entity-card').forEach(card => card.classList.remove('active'));
            event.currentTarget.classList.add('active');

            document.getElementById('entityTitle').textContent = escapeHtml(currentEntity.name);
            document.getElementById('dataTable').classList.remove('hidden');
            document.getElementById('table').classList.add('hidden');
            document.getElementById('loadingMessage').classList.remove('hidden');
            document.getElementById('errorMessage').classList.add('hidden');

            try {
                const response = await fetch('/api/admin/data/' + apiPath, {
                    headers: { 'Authorization': 'Bearer ' + token }
                });

                if (!response.ok) throw new Error('Failed to load data');

                const data = await response.json();
                renderTable(data);
            } catch (error) {
                document.getElementById('errorMessage').textContent = 'Error: ' + escapeHtml(error.message);
                document.getElementById('errorMessage').classList.remove('hidden');
                document.getElementById('loadingMessage').classList.add('hidden');
            }
        }

        function renderTable(data) {
            const tableHead = document.getElementById('tableHead');
            const tableBody = document.getElementById('tableBody');

            if (!data || data.length === 0) {
                document.getElementById('loadingMessage').textContent = 'No data available';
                return;
            }

            // Build table header
            const attrs = currentEntity.attributes;
            tableHead.innerHTML = '<tr>' + 
                attrs.map(attr => '<th>' + escapeHtml(attr.name) + '</th>').join('') +
                '<th>Actions</th></tr>';

            // Build table body
            tableBody.innerHTML = data.map(row => {
                const pk = attrs.find(a => a.primaryKey);
                const id = row[pk.name];
                return '<tr>' +
                    attrs.map(attr => '<td>' + escapeHtml(String(row[attr.name] ?? '')) + '</td>').join('') +
                    '<td><button class="btn btn-danger btn-sm" onclick="deleteRow(' + id + ')">Delete</button></td>' +
                    '</tr>';
            }).join('');

            document.getElementById('table').classList.remove('hidden');
            document.getElementById('loadingMessage').classList.add('hidden');
        }

        async function deleteRow(id) {
            if (!confirm('Are you sure you want to delete this item?')) return;

            try {
                const response = await fetch('/api/admin/data/' + currentEntity.apiPath + '/' + id, {
                    method: 'DELETE',
                    headers: { 'Authorization': 'Bearer ' + token }
                });

                if (!response.ok) throw new Error('Failed to delete');

                selectEntity(currentEntity.apiPath);
            } catch (error) {
                alert('Error deleting item: ' + error.message);
            }
        }

        function escapeHtml(text) {
            const div = document.createElement('div');
            div.textContent = text;
            return div.innerHTML;
        }
    </script>
</body>
</html>
