create or replace PROCEDURE       "RECO4_BLACK_TD2PD_UI_PROC"
AS
    v_count NUMBER;

    FUNCTION is_valid_dblink(p_name IN VARCHAR2) RETURN BOOLEAN IS
    BEGIN
        RETURN REGEXP_LIKE(p_name, '^M[A-Z0-9_]+$');
    END is_valid_dblink;

BEGIN
    ----------------------------------------------------------------
    -- 0) BBID resolution: derive ACCOUNT_ID for black-profile rows.
    --    For uploaded black profiles, HOMES_ID is the BBID and ACCOUNT_ID
    --    starts NULL. We mirror O2A.RECO2_BBID_PROC's resolution logic
    --    against *_UI tables so Step 1 onwards can join on ACCOUNT_ID.
    ----------------------------------------------------------------
    DELETE FROM HOMES_RECO_BBID_UI;

    INSERT INTO HOMES_RECO_BBID_UI
    WITH latest_dp AS (
        SELECT dp.billable_account_id,
               dp.dunning_profile_id,
               ROW_NUMBER() OVER (
                   PARTITION BY dp.billable_account_id
                   ORDER BY dp.start_date DESC, dp.rowid DESC
               ) AS rn
          FROM udp_user.dunning_profile_details@UDPRPT dp
         WHERE dp.billable_account_id IN (SELECT HOMES_ID FROM HOMES_RECO_TD2PD_UI)
    )
    SELECT a.billable_account_id,
           a.dunning_profile_id,
           b.parent_service_account,
           b.service_account_id
      FROM latest_dp a
      JOIN udp_user.service_details@UDPRPT b
        ON b.dunning_profile_id = a.dunning_profile_id
     WHERE a.rn = 1
       AND b.service_type IN ('DSL', 'MSISDN');

    -- BF_EVENT_ID := HOMES_ID for everything BBID returned (matches prod proc)
    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT BILLABLE_ACCOUNT_ID,
               MAX(PARENT_SERVICE_ACCOUNT) AS PARENT_SERVICE_ACCOUNT
          FROM HOMES_RECO_BBID_UI
         GROUP BY BILLABLE_ACCOUNT_ID
    ) sor
    ON (trgt.HOMES_ID = sor.BILLABLE_ACCOUNT_ID)
    WHEN MATCHED THEN
        UPDATE SET trgt.BF_EVENT_ID = sor.BILLABLE_ACCOUNT_ID;

    -- ACCOUNT_ID := PARENT_SERVICE_ACCOUNT (only fills the NULLs, i.e. black rows)
    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT BILLABLE_ACCOUNT_ID,
               MAX(PARENT_SERVICE_ACCOUNT) AS PARENT_SERVICE_ACCOUNT
          FROM HOMES_RECO_BBID_UI
         GROUP BY BILLABLE_ACCOUNT_ID
    ) sor
    ON (trgt.HOMES_ID = sor.BILLABLE_ACCOUNT_ID)
    WHEN MATCHED THEN
        UPDATE SET trgt.ACCOUNT_ID = sor.PARENT_SERVICE_ACCOUNT
         WHERE trgt.ACCOUNT_ID IS NULL;

    -- Archive fallback when live BBID has no record for the uploaded HOMES_ID
    SELECT COUNT(*) INTO v_count
      FROM HOMES_RECO_TD2PD_UI
     WHERE ACCOUNT_ID IS NULL;

    IF v_count > 0 THEN
        INSERT INTO HOMES_RECO_BBID_UI
        WITH latest_dp AS (
            SELECT dp.billable_account_id,
                   dp.dunning_profile_id,
                   ROW_NUMBER() OVER (
                       PARTITION BY dp.billable_account_id
                       ORDER BY dp.start_date DESC, dp.rowid DESC
                   ) AS rn
              FROM udp_user.dunning_profile_details_archive@UDPRPT dp
             WHERE dp.billable_account_id IN (
                       SELECT HOMES_ID FROM HOMES_RECO_TD2PD_UI WHERE ACCOUNT_ID IS NULL
                   )
        )
        SELECT a.billable_account_id,
               a.dunning_profile_id,
               b.parent_service_account,
               b.service_account_id
          FROM latest_dp a
          JOIN udp_user.service_details_archive@UDPRPT b
            ON b.dunning_profile_id = a.dunning_profile_id
         WHERE a.rn = 1
           AND b.service_type IN ('DSL', 'MSISDN');

        MERGE INTO HOMES_RECO_TD2PD_UI trgt
        USING (
            SELECT BILLABLE_ACCOUNT_ID,
                   MAX(PARENT_SERVICE_ACCOUNT) AS PARENT_SERVICE_ACCOUNT
              FROM HOMES_RECO_BBID_UI
             GROUP BY BILLABLE_ACCOUNT_ID
        ) sor
        ON (trgt.HOMES_ID = sor.BILLABLE_ACCOUNT_ID)
        WHEN MATCHED THEN
            UPDATE SET trgt.ACCOUNT_ID = sor.PARENT_SERVICE_ACCOUNT
             WHERE trgt.ACCOUNT_ID IS NULL;
    END IF;

    COMMIT;

    ----------------------------------------------------------------
    -- 1) Refresh CU map staging and update HOMES_RECO_TD2PD_UI
    ----------------------------------------------------------------
    EXECUTE IMMEDIATE 'TRUNCATE TABLE RECO_TBB_ACCOUNT_CU_UI';

    INSERT INTO RECO_TBB_ACCOUNT_CU_UI (EXTERNAL_ID, ACCOUNT_NO, CU)
    SELECT a.EXTERNAL_ID, a.ACCOUNT_NO, TRIM(b.DSQUERY) AS CU
      FROM external_id_acct_map@prdK6CAT a
      JOIN SERVER_DEFINITION@prdK6CAT b ON a.SERVER_ID = b.SERVER_ID
      JOIN HOMES_RECO_TD2PD_UI c        ON a.external_id = c.ACCOUNT_ID
     WHERE a.INACTIVE_DATE IS NULL
       AND a.EXTERNAL_ID_TYPE = 1;

    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT EXTERNAL_ID, ACCOUNT_NO, CU
          FROM (
                SELECT EXTERNAL_ID, ACCOUNT_NO, CU,
                       ROW_NUMBER() OVER (PARTITION BY EXTERNAL_ID ORDER BY EXTERNAL_ID DESC, ROWID) rn1
                  FROM (
                        SELECT EXTERNAL_ID, ACCOUNT_NO, CU,
                               ROW_NUMBER() OVER (PARTITION BY ACCOUNT_NO ORDER BY ACCOUNT_NO DESC, ROWID) rn0
                          FROM RECO_TBB_ACCOUNT_CU_UI
                       )
                 WHERE rn0 = 1
               )
         WHERE rn1 = 1
    ) sor
    ON (trgt.ACCOUNT_ID = sor.EXTERNAL_ID)
    WHEN MATCHED THEN
        UPDATE SET trgt.FX_ACCOUNT_NO = sor.ACCOUNT_NO, trgt.CU_NAME = sor.CU;

    ----------------------------------------------------------------
    -- 2) UDP/HOMES flags
    ----------------------------------------------------------------
    DECLARE
        CURSOR cur_accounts IS
            SELECT DISTINCT FX_ACCOUNT_NO, CU_NAME
              FROM HOMES_RECO_TD2PD_UI
             WHERE FX_ACCOUNT_NO IS NOT NULL AND CU_NAME IS NOT NULL;
        v_sql   VARCHAR2(32767);
        v_mcu   VARCHAR2(128);
        v_udp   VARCHAR2(4000);
        v_homes VARCHAR2(4000);
        v_hms   VARCHAR2(4000);
    BEGIN
        FOR rec IN cur_accounts LOOP
            v_mcu := 'M' || rec.CU_NAME;
            IF NOT is_valid_dblink(v_mcu) THEN
                RAISE_APPLICATION_ERROR(-20001, 'Invalid DB link token: ' || v_mcu);
            END IF;
            v_sql :=
                'SELECT MAX(CASE WHEN c.param_id = 10217 THEN c.param_value END),
                        MAX(CASE WHEN c.param_id = 1180  THEN c.param_value END),
                        MAX(CASE WHEN c.param_id = 1183  THEN c.param_value END)
                   FROM cmf_ext_data@' || v_mcu || ' c
                   JOIN customer_id_acct_map@' || v_mcu || ' ciam ON c.account_no = ciam.account_no
                  WHERE ciam.external_id_type = 1
                    AND c.param_id IN (1180, 10217, 1183)
                    AND c.account_no = :p_acc';
            EXECUTE IMMEDIATE v_sql
                INTO v_udp, v_homes, v_hms
                USING rec.FX_ACCOUNT_NO;
            UPDATE HOMES_RECO_TD2PD_UI
               SET UDP_MIG_TAG = v_udp, HOMES_TAG = v_homes, HMS_TAG_dlt = v_hms
             WHERE FX_ACCOUNT_NO = rec.FX_ACCOUNT_NO;
        END LOOP;
    END;

    ----------------------------------------------------------------
    -- HOMES_RECO_FEED_CHK (BDP)
    ----------------------------------------------------------------
    DECLARE
        CURSOR cur_accounts IS
            SELECT DISTINCT FX_ACCOUNT_NO, CU_NAME
              FROM HOMES_RECO_TD2PD_UI
             WHERE FX_ACCOUNT_NO IS NOT NULL AND CU_NAME IS NOT NULL;
        v_sql VARCHAR2(32767);
        v_mcu VARCHAR2(128);
        v_pub DATE;
        v_resp VARCHAR2(4000);
    BEGIN
        FOR rec IN cur_accounts LOOP
            v_mcu := 'M' || rec.CU_NAME;
            IF NOT is_valid_dblink(v_mcu) THEN
                RAISE_APPLICATION_ERROR(-20001, 'Invalid DB link token: ' || v_mcu);
            END IF;
            v_sql :=
                'SELECT a.PUBLISH_DATE, a.RESP
                   FROM BH_DUNNING_PROFILE@' || v_mcu || ' a
                  WHERE a.account_no = :p_acc
                    AND a.action = ''PROFILE_CREATE''
                    AND a.PUBLISH_DATE = (
                         SELECT MAX(b.publish_date)
                           FROM BH_DUNNING_PROFILE@' || v_mcu || ' b
                          WHERE b.account_no = a.account_no AND b.action = ''PROFILE_CREATE''
                    )
                    AND ROWNUM = 1';
            BEGIN
                EXECUTE IMMEDIATE v_sql INTO v_pub, v_resp USING rec.FX_ACCOUNT_NO;
                UPDATE HOMES_RECO_TD2PD_UI
                   SET BDP_PUBLISH_DATE = v_pub, BDP_RESP = v_resp
                 WHERE FX_ACCOUNT_NO = rec.FX_ACCOUNT_NO;
            EXCEPTION
                WHEN NO_DATA_FOUND THEN NULL;
            END;
        END LOOP;
    END;

    ----------------------------------------------------------------
    -- 3) Bill period (DK6 CUs)
    ----------------------------------------------------------------
    DECLARE
        v_mcu        VARCHAR2(128);
        v_cu         VARCHAR2(128);
        v_sql        VARCHAR2(32767);
        v_acc_list    DBMS_SQL.VARCHAR2_TABLE;
        v_period_list DBMS_SQL.VARCHAR2_TABLE;
    BEGIN
        FOR r IN (SELECT DISTINCT CU_NAME FROM HOMES_RECO_TD2PD_UI WHERE CU_NAME LIKE '%DK6%') LOOP
            v_cu  := r.CU_NAME;
            v_mcu := 'M' || v_cu;
            IF NOT is_valid_dblink(v_mcu) THEN
                RAISE_APPLICATION_ERROR(-20002, 'Invalid DB link token: ' || v_mcu);
            END IF;
            v_sql :=
                'SELECT a.fx_account_no, TO_CHAR(MAX(b.bill_period))
                   FROM HOMES_RECO_TD2PD_UI a
                   JOIN cmf@' || v_mcu || ' b ON a.fx_account_no = b.account_no
                  WHERE a.cu_name = :p_cu
                  GROUP BY a.fx_account_no';
            EXECUTE IMMEDIATE v_sql BULK COLLECT INTO v_acc_list, v_period_list USING v_cu;
            FOR i IN 1 .. v_acc_list.COUNT LOOP
                UPDATE HOMES_RECO_TD2PD_UI
                   SET bill_period = v_period_list(i)
                 WHERE FX_ACCOUNT_NO = v_acc_list(i);
            END LOOP;
        END LOOP;
    END;

    ----------------------------------------------------------------
    -- 4) Overdue balance (DK6 CUs)
    ----------------------------------------------------------------
    DECLARE
        v_mcu   VARCHAR2(128);
        v_cu    VARCHAR2(128);
        v_sql   VARCHAR2(32767);
        v_acc_list   DBMS_SQL.VARCHAR2_TABLE;
        v_bal_list   DBMS_SQL.NUMBER_TABLE;
    BEGIN
        FOR r IN (SELECT DISTINCT CU_NAME FROM HOMES_RECO_TD2PD_UI WHERE CU_NAME LIKE '%DK6%') LOOP
            v_cu  := r.CU_NAME;
            v_mcu := 'M' || v_cu;
            IF NOT is_valid_dblink(v_mcu) THEN
                RAISE_APPLICATION_ERROR(-20003, 'Invalid DB link token: ' || v_mcu);
            END IF;
            v_sql :=
                'SELECT b.fx_account_no, NVL(SUM(cb.balance_due), 0)/100
                   FROM cmf_balance@' || v_mcu || ' cb
                   JOIN HOMES_RECO_TD2PD_UI b ON cb.account_no = b.fx_account_no
                  WHERE b.cu_name = :p_cu
                    AND (cb.ppdd_date < SYSDATE OR cb.ppdd_date IS NULL)
                  GROUP BY b.fx_account_no';
            EXECUTE IMMEDIATE v_sql BULK COLLECT INTO v_acc_list, v_bal_list USING v_cu;
            FOR i IN 1 .. v_acc_list.COUNT LOOP
                UPDATE HOMES_RECO_TD2PD_UI
                   SET overdue_fx = v_bal_list(i)
                 WHERE FX_ACCOUNT_NO = v_acc_list(i);
            END LOOP;
        END LOOP;
    END;

    ----------------------------------------------------------------
    -- 5) Latest PPDD_DATE (DK6)
    ----------------------------------------------------------------
    EXECUTE IMMEDIATE 'TRUNCATE TABLE RECO_TBB_PPDD_UI';

    DECLARE
        v_sql VARCHAR2(32767);
        v_mcu VARCHAR2(128);
    BEGIN
        FOR r IN (SELECT DISTINCT CU_NAME FROM HOMES_RECO_TD2PD_UI WHERE CU_NAME LIKE '%DK6%') LOOP
            v_mcu := 'M' || r.CU_NAME;
            IF NOT is_valid_dblink(v_mcu) THEN
                RAISE_APPLICATION_ERROR(-20004, 'Invalid DB link: ' || v_mcu);
            END IF;
            v_sql :=
                'INSERT INTO RECO_TBB_PPDD_UI(ppdd_date, account_no)
                 SELECT MAX(a.ppdd_date), a.account_no
                   FROM cmf_balance@' || v_mcu || ' a
                   JOIN HOMES_RECO_TD2PD_UI b ON a.account_no = b.fx_account_no
                  WHERE a.ppdd_date < SYSDATE
                  GROUP BY a.account_no';
            EXECUTE IMMEDIATE v_sql;
        END LOOP;
    END;

    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT TO_CHAR(account_no) AS account_no, ppdd_date
          FROM (
                SELECT account_no, ppdd_date,
                       ROW_NUMBER() OVER (PARTITION BY account_no ORDER BY ppdd_date DESC NULLS LAST, ROWID) rn
                  FROM RECO_TBB_PPDD_UI
                 WHERE ppdd_date IS NOT NULL
               )
         WHERE rn = 1
    ) sor
    ON (TO_CHAR(trgt.FX_ACCOUNT_NO) = sor.account_no)
    WHEN MATCHED THEN
        UPDATE SET trgt.PPDD_DATE = sor.ppdd_date;

    ----------------------------------------------------------------
    -- 6) Latest BDER action within last 180 days (DK6)
    ----------------------------------------------------------------
    EXECUTE IMMEDIATE 'TRUNCATE TABLE RECO_TBB_BDER_UI';

    DECLARE
        v_sql VARCHAR2(32767);
        v_mcu VARCHAR2(128);
    BEGIN
        FOR r IN (SELECT DISTINCT CU_NAME FROM HOMES_RECO_TD2PD_UI WHERE CU_NAME LIKE '%DK6%') LOOP
            v_mcu := 'M' || r.CU_NAME;
            IF NOT is_valid_dblink(v_mcu) THEN
                RAISE_APPLICATION_ERROR(-20006, 'Invalid DB link: ' || v_mcu);
            END IF;
            v_sql :=
                'INSERT INTO RECO_TBB_BDER_UI(action_bder, publish_date, account_no, SERVICE_EXTERNAL_ID, IMSI)
                 SELECT a.requested_action || ''-'' || TRIM(a.recommended_by),
                        a.publish_date, a.account_no, a.SERVICE_EXTERNAL_ID, a.IMSI
                   FROM BH_DUNNING_EXPOSURE_RECOMMEND@' || v_mcu || ' a
                   JOIN HOMES_RECO_TD2PD_UI b ON a.account_no = b.fx_account_no
                  WHERE b.cu_name = :p_cu
                    AND a.event_status IN (3,10,2)
                    AND a.publish_date > SYSDATE - 180';
            EXECUTE IMMEDIATE v_sql USING r.CU_NAME;
        END LOOP;
    END;

    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT TO_CHAR(account_no) AS account_no, action_bder, publish_date
          FROM (
                SELECT account_no, action_bder, publish_date,
                       ROW_NUMBER() OVER (PARTITION BY account_no ORDER BY publish_date DESC, action_bder DESC, ROWID) rn
                  FROM RECO_TBB_BDER_UI
               )
         WHERE rn = 1
    ) sor
    ON (TO_CHAR(trgt.FX_ACCOUNT_NO) = sor.account_no)
    WHEN MATCHED THEN
        UPDATE SET trgt.PUBLISH_DATE = sor.publish_date, trgt.BDER_ACTION = sor.action_bder;

    ----------------------------------------------------------------
    -- SIEBEL STATUS MAP
    ----------------------------------------------------------------
    EXECUTE IMMEDIATE 'TRUNCATE TABLE RECO_SEIBEL_STS_UI';

    DECLARE
        v_sql VARCHAR2(32767);
        v_mcu VARCHAR2(128);
    BEGIN
        FOR r IN (SELECT DISTINCT cu_name FROM HOMES_RECO_TD2PD_UI WHERE cu_name LIKE '%DK6%') LOOP
            v_mcu := 'M' || r.cu_name;
            IF NOT is_valid_dblink(v_mcu) THEN
                RAISE_APPLICATION_ERROR(-20006, 'Invalid DB link: ' || v_mcu);
            END IF;
            v_sql :=
                'INSERT INTO RECO_SEIBEL_STS_UI (
                     account_no, publish_date, service_external_id, imsi,
                     status_service_external_id, status_imsi, status_seibel
                 )
                 SELECT account_no, publish_date, service_external_id, imsi,
                        final_sts_svc, final_sts_imsi, final_status
                   FROM (
                         SELECT s.account_no, s.publish_date, s.service_external_id, s.imsi,
                                NVL(sa_hb_msisdn.status_cd, ''NA'') || '' _ '' || NVL(sa_hb_imsi.status_cd, ''NA'') AS status_hb,
                                NVL(sa_mob_msisdn.status_cd, ''NA'') || '' _ '' || NVL(sa_mob_imsi.status_cd, ''NA'') AS status_mob,
                                CASE WHEN NVL(sa_hb_msisdn.status_cd, ''NA'') || '' _ '' || NVL(sa_hb_imsi.status_cd, ''NA'') != ''NA _ NA''
                                     THEN NVL(sa_hb_msisdn.status_cd, ''NA'') || '' _ '' || NVL(sa_hb_imsi.status_cd, ''NA'')
                                     ELSE NVL(sa_mob_msisdn.status_cd, ''NA'') || '' _ '' || NVL(sa_mob_imsi.status_cd, ''NA'') END AS final_status,
                                CASE WHEN NVL(sa_hb_msisdn.status_cd, ''NA'') || '' _ '' || NVL(sa_hb_imsi.status_cd, ''NA'') != ''NA _ NA''
                                     THEN sa_hb_msisdn.status_cd ELSE sa_mob_msisdn.status_cd END AS final_sts_svc,
                                CASE WHEN NVL(sa_hb_msisdn.status_cd, ''NA'') || '' _ '' || NVL(sa_hb_imsi.status_cd, ''NA'') != ''NA _ NA''
                                     THEN sa_hb_imsi.status_cd ELSE sa_mob_imsi.status_cd END AS final_sts_imsi
                           FROM (
                                 SELECT account_no, action_bder, publish_date, service_external_id, imsi,
                                        ROW_NUMBER() OVER (PARTITION BY account_no ORDER BY publish_date DESC, action_bder DESC, ROWID) AS rn
                                   FROM RECO_TBB_BDER_UI
                               ) s
                           LEFT JOIN Siebel.s_asset@hbsiebel sa_hb_msisdn  ON sa_hb_msisdn.serial_num = s.service_external_id
                           LEFT JOIN Siebel.s_asset@hbsiebel sa_hb_imsi    ON sa_hb_imsi.serial_num = s.imsi
                           LEFT JOIN Siebel.s_asset@siebel   sa_mob_msisdn ON sa_mob_msisdn.serial_num = s.service_external_id
                           LEFT JOIN Siebel.s_asset@siebel   sa_mob_imsi   ON sa_mob_imsi.serial_num = s.imsi
                          WHERE s.rn = 1
                            AND EXISTS (
                                  SELECT 1 FROM HOMES_RECO_TD2PD_UI b
                                   WHERE b.fx_account_no = s.account_no AND b.cu_name = :p_cu
                               )
                       ) x
                  WHERE final_status != ''NA _ NA''';
            EXECUTE IMMEDIATE v_sql USING r.cu_name;
        END LOOP;
    END;

    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT TO_CHAR(account_no) AS account_no, status_seibel
          FROM (
                SELECT account_no, status_seibel,
                       ROW_NUMBER() OVER (PARTITION BY account_no ORDER BY publish_date DESC, status_service_external_id, status_imsi DESC, ROWID) rn
                  FROM RECO_SEIBEL_STS_UI
               )
         WHERE rn = 1
    ) sor
    ON (TO_CHAR(trgt.fx_account_no) = sor.account_no)
    WHEN MATCHED THEN UPDATE SET trgt.status_seibel = sor.status_seibel
    WHEN NOT MATCHED THEN INSERT (fx_account_no, status_seibel) VALUES (sor.account_no, sor.status_seibel);

    ----------------------------------------------------------------
    -- 7) UDP action MAP
    ----------------------------------------------------------------
    EXECUTE IMMEDIATE 'TRUNCATE TABLE HOMES_RECO_UDP_UI';

    INSERT INTO HOMES_RECO_UDP_UI (
        DUNNING_PROFILE_ID, BILLABLE_ACCOUNT_ID, DUNNING_STATUS_ID, LOB_ID,
        LAST_UPDATED_DATE, END_DATE, DEPOSIT, EXCLUSION_END_DATE, EXCLUSION_START_DATE,
        exclusion_day, OVERDUE, POLICY_ID, THRESHOLD
    )
    SELECT a.DUNNING_PROFILE_ID, a.BILLABLE_ACCOUNT_ID, a.DUNNING_STATUS_ID, a.LOB_ID,
           a.LAST_UPDATED_DATE, a.END_DATE, a.DEPOSIT, a.EXCLUSION_END_DATE, a.EXCLUSION_START_DATE,
           NVL(ROUND(EXTRACT(DAY FROM (a.EXCLUSION_END_DATE - a.EXCLUSION_START_DATE))), 0),
           a.OVERDUE, a.POLICY_ID,
           (SELECT VALUE FROM UDP_USER.POLICY_RULES@UDPRPT WHERE POLICY_ID = a.POLICY_ID AND ATTRIBUTE_ID = 122)
      FROM UDP_USER.DUNNING_profile_details@UDPRPT a
     WHERE a.BILLABLE_ACCOUNT_ID IN (SELECT HOMES_ID FROM HOMES_RECO_TD2PD_UI)
       AND a.ROWID IN (
               SELECT MAX(b.ROWID) KEEP (DENSE_RANK FIRST ORDER BY b.START_DATE DESC)
                 FROM UDP_USER.DUNNING_profile_details@UDPRPT b
                WHERE b.BILLABLE_ACCOUNT_ID IN (SELECT HOMES_ID FROM HOMES_RECO_TD2PD_UI)
                GROUP BY b.BILLABLE_ACCOUNT_ID
             );

    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT DUNNING_PROFILE_ID, TO_CHAR(BILLABLE_ACCOUNT_ID) AS BILLABLE_ACCOUNT_ID, DUNNING_STATUS_ID, LOB_ID,
               LAST_UPDATED_DATE, END_DATE, DEPOSIT, EXCLUSION_END_DATE, EXCLUSION_START_DATE,
               EXCLUSION_DAY, OVERDUE, POLICY_ID, THRESHOLD
          FROM (
                SELECT u.*,
                       ROW_NUMBER() OVER (
                           PARTITION BY u.BILLABLE_ACCOUNT_ID
                           ORDER BY NVL(u.LAST_UPDATED_DATE, DATE '1900-01-01') DESC,
                                    NVL(u.END_DATE, DATE '1900-01-01') DESC, u.ROWID
                       ) rn
                  FROM HOMES_RECO_UDP_UI u
               )
         WHERE rn = 1
    ) sor
    ON (TO_CHAR(trgt.HOMES_ID) = sor.BILLABLE_ACCOUNT_ID)
    WHEN MATCHED THEN
        UPDATE SET trgt.UDP_DPD = sor.DUNNING_PROFILE_ID,
                   trgt.DUNNING_STATUS_ID = sor.DUNNING_STATUS_ID,
                   trgt.LOB_NAME = sor.LOB_ID,
                   trgt.UDP_LAST_UPDATED_DATE = sor.LAST_UPDATED_DATE,
                   trgt.UDP_END_DATE = sor.END_DATE,
                   trgt.DEPOSIT = sor.DEPOSIT,
                   trgt.EXCLUSION_END_DATE = sor.EXCLUSION_END_DATE,
                   trgt.EXCLUSION_START_DATE = sor.EXCLUSION_START_DATE,
                   trgt.EXCLUSION_DAY = sor.EXCLUSION_DAY,
                   trgt.UDP_OVERDUE = sor.OVERDUE,
                   trgt.POLICY_ID = sor.POLICY_ID,
                   trgt.THRESHOLD_VALUE = sor.THRESHOLD;

    ----------------------------------------------------------------
    -- 8) SI Fetch MAP
    ----------------------------------------------------------------
    EXECUTE IMMEDIATE 'TRUNCATE TABLE HOMES_RECO_UDP2_UI';

    INSERT INTO HOMES_RECO_UDP2_UI
    SELECT * FROM UDP_USER.service_details@UDPRPT
     WHERE DUNNING_PROFILE_ID IN (SELECT UDP_DPD FROM HOMES_RECO_TD2PD_UI);

    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        WITH ranked AS (
            SELECT u.dunning_profile_id, UPPER(u.service_type) AS service_type,
                   u.service_id, u.parent_service_account, u.last_updated_date,
                   ROW_NUMBER() OVER (
                       PARTITION BY u.dunning_profile_id, UPPER(u.service_type)
                       ORDER BY NVL(u.last_updated_date, DATE '1900-01-01') DESC, u.ROWID
                   ) rn
              FROM HOMES_RECO_UDP2_UI u
             WHERE UPPER(u.service_type) IN ('DSL', 'VOICE')
        )
        SELECT TO_CHAR(dunning_profile_id) AS dunning_profile_id,
               MAX(CASE WHEN service_type = 'DSL'   AND rn = 1 THEN service_id END) AS dsl_service_id,
               MAX(CASE WHEN service_type = 'VOICE' AND rn = 1 THEN service_id END) AS voice_service_id,
               MAX(parent_service_account) KEEP (DENSE_RANK LAST ORDER BY NVL(last_updated_date, DATE '1900-01-01')) AS parent_service_account
          FROM ranked
         GROUP BY dunning_profile_id
    ) sor
    ON (TO_CHAR(trgt.UDP_DPD) = sor.dunning_profile_id)
    WHEN MATCHED THEN
        UPDATE SET trgt.DSL = NVL(sor.dsl_service_id, trgt.DSL),
                   trgt.VOICE = NVL(sor.voice_service_id, trgt.VOICE),
                   trgt.PARENT_SERVICE_ACCOUNT = NVL(sor.parent_service_account, trgt.PARENT_SERVICE_ACCOUNT);

    ----------------------------------------------------------------
    -- Activity instance
    ----------------------------------------------------------------
    EXECUTE IMMEDIATE 'TRUNCATE TABLE HOMES_RECO_ACTINST_UI';

    INSERT INTO HOMES_RECO_ACTINST_UI (BUSINESS_KEY_, HANDLER_CFG_, DUEDATE_, PROC_INST_ID_)
    SELECT b.BUSINESS_KEY_, a.HANDLER_CFG_, a.DUEDATE_, b.PROC_INST_ID_
      FROM UDP_teluser.ACT_RU_JOB@udprpt a
      JOIN UDP_teluser.ACT_HI_PROCINST@udprpt b ON a.PROCESS_INSTANCE_ID_ = b.PROC_INST_ID_
     WHERE b.BUSINESS_KEY_ IN (SELECT HOMES_ID FROM HOMES_RECO_TD2PD_UI);

    INSERT INTO HOMES_RECO_ACTINST_UI (BUSINESS_KEY_, HANDLER_CFG_, DUEDATE_, PROC_INST_ID_)
    SELECT b.BUSINESS_KEY_, a.HANDLER_CFG_, a.DUEDATE_, b.PROC_INST_ID_
      FROM UDP_user.ACT_RU_JOB@udprpt a
      JOIN UDP_user.ACT_HI_PROCINST@udprpt b ON a.PROCESS_INSTANCE_ID_ = b.PROC_INST_ID_
     WHERE b.BUSINESS_KEY_ IN (SELECT HOMES_ID FROM HOMES_RECO_TD2PD_UI);

    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT TO_CHAR(BUSINESS_KEY_) AS BUSINESS_KEY_, HANDLER_CFG_, DUEDATE_, PROC_INST_ID_
          FROM (
                SELECT BUSINESS_KEY_, HANDLER_CFG_, DUEDATE_, PROC_INST_ID_,
                       ROW_NUMBER() OVER (PARTITION BY BUSINESS_KEY_ ORDER BY ROWID) rn
                  FROM HOMES_RECO_ACTINST_UI
               )
         WHERE rn = 1
    ) sor
    ON (TO_CHAR(trgt.HOMES_ID) = sor.BUSINESS_KEY_)
    WHEN MATCHED THEN
        UPDATE SET trgt.HANDLER_CFG_ = sor.HANDLER_CFG_,
                   trgt.DUEDATE_ = sor.DUEDATE_,
                   trgt.PROC_INST_ID_ = sor.PROC_INST_ID_;

    ----------------------------------------------------------------
    -- Ops remarks
    ----------------------------------------------------------------
  UPDATE HOMES_RECO_TD2PD
  SET    ops_remarks = CASE
    WHEN BDER_ACTION LIKE 'TD-COL%'  AND homes_tag = 2 THEN 'Already Suspended through Collection and Unbundled from Homes'
    WHEN BDER_ACTION LIKE 'TD-UDP%'  OR  BDER_ACTION LIKE 'TD-COL%' THEN 'Already Suspended'
    WHEN BDER_ACTION LIKE 'TD-BARSAFE%' OR BDER_ACTION LIKE 'TD-QUERY%' THEN 'Already Suspended through Safecustody'
    WHEN BDER_ACTION LIKE 'OGB-REMOVE%' AND UDP_OVERDUE <= 0 THEN 'Payment received and Unbarred'
    WHEN BDER_ACTION LIKE 'TD-REMOVE%'  AND UDP_OVERDUE <= 0 THEN 'Payment received and RESUMED'
    WHEN BDER_ACTION LIKE 'TD-REMOVE%' AND STATUS_SEIBEL LIKE 'Suspended%' THEN 'Suspended at Sieble but Mismatch in Bder'    
    WHEN homes_tag = 2 AND BDER_ACTION LIKE 'TD-UDP%'  THEN 'Unbundled from Homes , So Disconnection/RESUMPTION to be taken through LOB'
    WHEN homes_tag = 1 AND BDER_ACTION LIKE 'TD-UDP%'  THEN 'Bundled under Homes , So take Disconnection/RESUMPTION through Black ID'
    WHEN homes_tag = 2 AND BDER_ACTION LIKE 'OGB-UDP%' THEN 'Unbundled from Homes , So Suspension/Unbarring to be taken through LOB'
    WHEN BDER_ACTION LIKE 'PD%' THEN 'Already disconnected'
    WHEN BDER_ACTION LIKE 'OGB-REMOVE-OCB%' THEN 'Already Unbarred through OCB'
    WHEN BDER_ACTION LIKE 'TD-REMOVE-OCB%' OR BDER_ACTION LIKE 'TD-REMOVE-BMF%' THEN 'Already RESUMED through OCB'
    WHEN BDER_ACTION LIKE 'TD-SADMIN%' THEN 'Voluntary Suspended through SADMIN'
    WHEN BDER_ACTION LIKE 'TD-FMS%'    THEN 'Suspended through FMS'
    WHEN BDER_ACTION LIKE 'TD-A%'      THEN 'Suspended through OLMID'
    WHEN BDER_ACTION LIKE 'TD-COM%'    THEN 'Suspended through COM'
    WHEN BDER_ACTION LIKE 'PD-SADMIN%' THEN 'Voluntary Diconnected through SADMIN'
    WHEN BDER_ACTION LIKE 'TD-UDP%'    THEN 'Already Suspended'
    WHEN BDER_ACTION LIKE 'OGB-UDP%'   THEN 'Already Barred'
    WHEN BDER_ACTION LIKE 'TD-REMOVE-UDP%'  THEN 'Already RESUMED'
    WHEN BDER_ACTION LIKE 'OGB-REMOVE-UDP%' THEN 'Already UNBARRED'
    WHEN BDER_ACTION LIKE 'TD-REMOVE-COL%'  THEN 'Already RESUMED through COL'
    WHEN BDER_ACTION LIKE 'OGB-REMOVE-COL%' THEN 'Already UNBARRED through COL'
    WHEN BDER_ACTION LIKE 'OGB-REMOVE-ADJ%' THEN 'Already UNBARRED through ADJ'
    WHEN BDER_ACTION LIKE 'TD-REMOVE-ADJ%'  THEN 'Already RESUMED through ADJ'
    WHEN homes_tag = 1 THEN 'Black profile to be reopen'
    WHEN DUNNING_STATUS_ID NOT IN (2,12) THEN 'Work FLow is sitting on ' || HANDLER_CFG_
    WHEN DUNNING_STATUS_ID IS NULL       THEN 'Validate the Profile'
    ELSE 'Validate the Profile' || HANDLER_CFG_
  END;
  COMMIT;

    ----------------------------------------------------------------
    -- BF_EVENT_ID from HOMES_RECO_BBID_UI
    ----------------------------------------------------------------
    EXECUTE IMMEDIATE 'TRUNCATE TABLE HOMES_RECO_BBID_UI';

    INSERT INTO HOMES_RECO_BBID_UI
    WITH latest_dp AS (
        SELECT dp.billable_account_id, dp.dunning_profile_id,
               ROW_NUMBER() OVER (PARTITION BY dp.billable_account_id ORDER BY dp.start_date DESC, dp.ROWID DESC) AS rn
          FROM udp_user.dunning_profile_details@UDPRPT dp
    )
    SELECT a.billable_account_id, a.dunning_profile_id, b.parent_service_account, b.service_account_id
      FROM latest_dp a
      JOIN udp_user.service_details@UDPRPT b ON b.dunning_profile_id = a.dunning_profile_id
     WHERE a.rn = 1
       AND b.parent_service_account IN (SELECT HOMES_ID FROM HOMES_RECO_TD2PD_UI WHERE BF_EVENT_ID IS NULL)
       AND b.service_type IN ('DSL', 'MSISDN');
    COMMIT;

    MERGE INTO HOMES_RECO_TD2PD_UI trgt
    USING (
        SELECT BILLABLE_ACCOUNT_ID, TO_CHAR(MAX(PARENT_SERVICE_ACCOUNT)) AS PARENT_SERVICE_ACCOUNT
          FROM HOMES_RECO_BBID_UI
         GROUP BY BILLABLE_ACCOUNT_ID
    ) sor
    ON (TO_CHAR(trgt.HOMES_ID) = sor.PARENT_SERVICE_ACCOUNT)
    WHEN MATCHED THEN
        UPDATE SET trgt.BF_EVENT_ID = sor.BILLABLE_ACCOUNT_ID
         WHERE trgt.BF_EVENT_ID IS NULL;

    COMMIT;

EXCEPTION
    WHEN OTHERS THEN
        ROLLBACK;
        RAISE;
END RECO4_BLACK_TD2PD_UI_PROC;