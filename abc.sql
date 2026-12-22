SELECT
    *,
    ROW_NUMBER() OVER (PARTITION BY code ORDER BY code) AS partition_row_number
FROM your_table;
