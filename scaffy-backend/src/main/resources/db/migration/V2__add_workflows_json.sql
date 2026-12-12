-- Add workflows_json column to projects table
ALTER TABLE projects ADD COLUMN workflows_json TEXT;

-- Add workflows_json column to project_versions table
ALTER TABLE project_versions ADD COLUMN workflows_json TEXT;
