-- Lot 0.21.24 : archivage complet d'un client et de tous ses documents (ajout seul).
-- Supprimer un client SANS document reste une suppression ; avec des documents, tout est ARCHIVÉ :
-- rien n'est effacé, les numéros restent, l'historique et l'audit sont conservés.
alter table ventes.documents add column if not exists archive jsonb;  -- {le, par, motif} : devis, proformas, avoirs archivés
create index if not exists ventes_documents_archive_idx on ventes.documents ((archive->>'le')) where archive is not null;
