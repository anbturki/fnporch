\set password `echo "$FUNCTIONS_DB_PASSWORD"`
create role functions login password :'password';
create database functions owner functions;
