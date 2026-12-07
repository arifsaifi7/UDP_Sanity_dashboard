-- One current validation row per service id, filled from the same sources as
-- RECO4_BLACK_TD2PD_UI_PROC. Compile this in the schema that already has the
-- UDPRPT, prdK6CAT, hbsiebel, and siebel database links.
--
-- Reco job:
--   BEGIN RECO4_SVC_VALID_PROC(:service_id); END;
--   SELECT * FROM RECO4_SVC_VALID WHERE service_id_in = :service_id;
--
-- The input is matched, in this order, against service_id, service_account_id,
-- parent_service_account, and billable HOMES id. Live service/profile rows are
-- used first. Archive rows are used only when live has no match.
--
-- OPS_REMARKS uses the same CASE order as the procedure, including the branches
-- that procedure can never reach. VALID_RESULT is the easy check:
--   FAIL   no profile
--   GAP    profile found, account or CU missing
--   REVIEW remark asks for an action
--   OK     remark is an "already done" outcome

BEGIN
    EXECUTE IMMEDIATE '
        CREATE TABLE RECO4_SVC_VALID (
            SERVICE_ID_IN           VARCHAR2(64)  NOT NULL,
            LOADED_AT               DATE          DEFAULT SYSDATE NOT NULL,
            MATCHED_ON              VARCHAR2(30),
            PROFILE_SOURCE          VARCHAR2(10),
            SERVICE_ID              VARCHAR2(64),
            SERVICE_TYPE            VARCHAR2(30),
            SERVICE_ACCOUNT_ID      VARCHAR2(64),
            PARENT_SERVICE_ACCOUNT  VARCHAR2(64),
            ACCOUNT_ID              VARCHAR2(64),
            HOMES_ID                VARCHAR2(64),
            BF_EVENT_ID             VARCHAR2(64),
            DUNNING_PROFILE_ID      VARCHAR2(64),
            FX_ACCOUNT_NO           VARCHAR2(30),
            CU_NAME                 VARCHAR2(64),
            UDP_MIG_TAG             VARCHAR2(100),
            HOMES_TAG               VARCHAR2(100),
            HMS_TAG                 VARCHAR2(100),
            BDP_PUBLISH_DATE        DATE,
            BDP_RESP                VARCHAR2(4000),
            BILL_PERIOD             VARCHAR2(30),
            OVERDUE_FX              NUMBER,
            PPDD_DATE               DATE,
            BDER_ACTION             VARCHAR2(300),
            BDER_PUBLISH_DATE       DATE,
            BDER_SERVICE_ID         VARCHAR2(64),
            BDER_IMSI               VARCHAR2(64),
            STATUS_SEIBEL           VARCHAR2(100),
            STATUS_SERVICE          VARCHAR2(40),
            STATUS_IMSI             VARCHAR2(40),
            SIEBEL_SOURCE           VARCHAR2(10),
            UDP_DPD                 VARCHAR2(64),
            DUNNING_STATUS_ID       NUMBER,
            LOB_ID                  VARCHAR2(30),
            UDP_LAST_UPDATED_DATE   DATE,
            UDP_END_DATE            DATE,
            DEPOSIT                 NUMBER,
            EXCLUSION_START_DATE    DATE,
            EXCLUSION_END_DATE      DATE,
            EXCLUSION_DAY           NUMBER,
            UDP_OVERDUE             NUMBER,
            POLICY_ID               VARCHAR2(64),
            THRESHOLD_VALUE         VARCHAR2(100),
            DSL_SERVICE_ID          VARCHAR2(64),
            VOICE_SERVICE_ID        VARCHAR2(64),
            HANDLER_CFG             VARCHAR2(1000),
            DUE_DATE                DATE,
            PROC_INST_ID            VARCHAR2(64),
            WORKFLOW_SOURCE         VARCHAR2(20),
            OPS_REMARKS             VARCHAR2(500),
            CHK_PROFILE             CHAR(1),
            CHK_ACCOUNT             CHAR(1),
            CHK_CU                  CHAR(1),
            CHK_DK6                 CHAR(1),
            CHK_HOMES_TAG           CHAR(1),
            CHK_BDP                 CHAR(1),
            CHK_BDER                CHAR(1),
            CHK_SIEBEL              CHAR(1),
            CHK_DUNNING_STATUS      CHAR(1),
            CHK_EXCLUSION           CHAR(1),
            CHK_OVERDUE             CHAR(1),
            CHK_WORKFLOW            CHAR(1),
            CHK_SERVICE_ON_PROFILE  CHAR(1),
            VALID_RESULT            VARCHAR2(10),
            STEP_ERROR              VARCHAR2(4000),
            CONSTRAINT RECO4_SVC_VALID_PK PRIMARY KEY (SERVICE_ID_IN)
        )';
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE != -955 THEN
            RAISE;
        END IF;
END;
/

BEGIN
    EXECUTE IMMEDIATE '
        CREATE TABLE RECO4_SVC_VALID_IN (
            SERVICE_ID VARCHAR2(64) NOT NULL,
            CONSTRAINT RECO4_SVC_VALID_IN_PK PRIMARY KEY (SERVICE_ID)
        )';
EXCEPTION
    WHEN OTHERS THEN
        IF SQLCODE != -955 THEN
            RAISE;
        END IF;
END;
/

CREATE OR REPLACE PROCEDURE RECO4_SVC_VALID_PROC (p_service_id IN VARCHAR2)
AS
    v_id            VARCHAR2(64) := TRIM(p_service_id);
    v_err           VARCHAR2(4000);
    v_matched_on    VARCHAR2(30);
    v_source        VARCHAR2(10);
    v_service_id    VARCHAR2(64);
    v_service_type  VARCHAR2(30);
    v_svc_acct      VARCHAR2(64);
    v_parent        VARCHAR2(64);
    v_homes         VARCHAR2(64);
    v_profile       VARCHAR2(64);
    v_fx            VARCHAR2(30);
    v_cu            VARCHAR2(64);
    v_link          VARCHAR2(128);
    v_udp_tag       VARCHAR2(100);
    v_homes_tag     VARCHAR2(100);
    v_hms_tag       VARCHAR2(100);
    v_htag_num      NUMBER;
    v_bdp_date      DATE;
    v_bdp_resp      VARCHAR2(4000);
    v_bill_period   VARCHAR2(30);
    v_overdue_fx    NUMBER;
    v_ppdd          DATE;
    v_bder          VARCHAR2(300);
    v_bder_date     DATE;
    v_bder_svc      VARCHAR2(64);
    v_bder_imsi     VARCHAR2(64);
    v_siebel        VARCHAR2(100);
    v_sts_svc       VARCHAR2(40);
    v_sts_imsi      VARCHAR2(40);
    v_siebel_src    VARCHAR2(10);
    v_hb_svc        VARCHAR2(40);
    v_hb_imsi       VARCHAR2(40);
    v_mob_svc       VARCHAR2(40);
    v_mob_imsi      VARCHAR2(40);
    v_hb            VARCHAR2(100);
    v_mob           VARCHAR2(100);
    v_dpd           VARCHAR2(64);
    v_status_id     NUMBER;
    v_lob           VARCHAR2(30);
    v_udp_updated   DATE;
    v_udp_end       DATE;
    v_deposit       NUMBER;
    v_excl_end      DATE;
    v_excl_start    DATE;
    v_excl_day      NUMBER;
    v_udp_overdue   NUMBER;
    v_policy        VARCHAR2(64);
    v_threshold     VARCHAR2(100);
    v_dsl           VARCHAR2(64);
    v_voice         VARCHAR2(64);
    v_handler       VARCHAR2(1000);
    v_due           DATE;
    v_proc          VARCHAR2(64);
    v_flow_src      VARCHAR2(20);
    v_remarks       VARCHAR2(500);
    v_chk_profile   CHAR(1) := 'N';
    v_chk_account   CHAR(1) := 'N';
    v_chk_cu        CHAR(1) := 'N';
    v_chk_dk6       CHAR(1) := 'N';
    v_chk_htag      CHAR(1) := 'U';
    v_chk_bdp       CHAR(1) := 'N';
    v_chk_bder      CHAR(1) := 'NA';
    v_chk_siebel    CHAR(1) := 'NA';
    v_chk_status    CHAR(1) := 'U';
    v_chk_excl      CHAR(1) := 'NA';
    v_chk_overdue   CHAR(1) := 'U';
    v_chk_flow      CHAR(1) := 'Y';
    v_chk_on_prof   CHAR(1) := 'N';
    v_result        VARCHAR2(10);
    v_sql           VARCHAR2(32767);
    v_found         BOOLEAN := FALSE;

    FUNCTION valid_link (p_name IN VARCHAR2) RETURN BOOLEAN IS
    BEGIN
        RETURN REGEXP_LIKE(p_name, '^M[A-Z0-9_]+$');
    END valid_link;

    PROCEDURE note (p_msg IN VARCHAR2) IS
    BEGIN
        v_err := SUBSTR(
            v_err || CASE WHEN v_err IS NOT NULL THEN ' | ' END || p_msg,
            1, 4000
        );
    END note;

    PROCEDURE find_service (p_suffix IN VARCHAR2, p_source IN VARCHAR2) IS
    BEGIN
        v_sql :=
            'SELECT billable_account_id, dunning_profile_id, service_id, service_type,
                    service_account_id, parent_service_account, matched_on
               FROM (
                     SELECT dp.billable_account_id,
                            dp.dunning_profile_id,
                            sd.service_id,
                            sd.service_type,
                            sd.service_account_id,
                            sd.parent_service_account,
                            CASE
                                WHEN TO_CHAR(sd.service_id) = :p THEN ''SERVICE_ID''
                                WHEN TO_CHAR(sd.service_account_id) = :p THEN ''SERVICE_ACCOUNT''
                                WHEN TO_CHAR(sd.parent_service_account) = :p THEN ''PARENT_ACCOUNT''
                                ELSE ''HOMES_ID''
                            END AS matched_on,
                            ROW_NUMBER() OVER (
                                ORDER BY CASE
                                             WHEN TO_CHAR(sd.service_id) = :p THEN 1
                                             WHEN TO_CHAR(sd.service_account_id) = :p THEN 2
                                             WHEN TO_CHAR(sd.parent_service_account) = :p THEN 3
                                             ELSE 4
                                         END,
                                         dp.start_date DESC,
                                         dp.rowid DESC
                            ) AS rn
                       FROM udp_user.service_details' || p_suffix || '@UDPRPT sd
                       JOIN udp_user.dunning_profile_details' || p_suffix || '@UDPRPT dp
                         ON dp.dunning_profile_id = sd.dunning_profile_id
                      WHERE TO_CHAR(sd.service_id) = :p
                         OR TO_CHAR(sd.service_account_id) = :p
                         OR TO_CHAR(sd.parent_service_account) = :p
                         OR TO_CHAR(dp.billable_account_id) = :p
                    )
              WHERE rn = 1';
        EXECUTE IMMEDIATE v_sql
            INTO v_homes, v_profile, v_service_id, v_service_type,
                 v_svc_acct, v_parent, v_matched_on
            USING v_id, v_id, v_id, v_id, v_id, v_id, v_id, v_id, v_id, v_id;
        v_source := p_source;
        v_found := TRUE;
    EXCEPTION
        WHEN NO_DATA_FOUND THEN
            NULL;
        WHEN OTHERS THEN
            note(p_source || ' lookup: ' || SQLERRM);
    END find_service;

BEGIN
    IF v_id IS NULL OR LENGTH(v_id) > 64 THEN
        RAISE_APPLICATION_ERROR(-20010, 'Service id is required and must be 64 characters or less');
    END IF;

    DELETE FROM RECO4_SVC_VALID WHERE service_id_in = v_id;

    find_service('', 'LIVE');
    IF NOT v_found THEN
        find_service('_archive', 'ARCHIVE');
    END IF;

    IF v_found THEN
        v_chk_profile := 'Y';

        BEGIN
            SELECT TO_CHAR(dunning_profile_id),
                   dunning_status_id,
                   TO_CHAR(lob_id),
                   last_updated_date,
                   end_date,
                   deposit,
                   exclusion_end_date,
                   exclusion_start_date,
                   NVL(ROUND(EXTRACT(DAY FROM (exclusion_end_date - exclusion_start_date))), 0),
                   overdue,
                   TO_CHAR(policy_id)
              INTO v_dpd, v_status_id, v_lob, v_udp_updated, v_udp_end,
                   v_deposit, v_excl_end, v_excl_start, v_excl_day,
                   v_udp_overdue, v_policy
              FROM (
                    SELECT a.*,
                           ROW_NUMBER() OVER (ORDER BY a.start_date DESC, a.rowid DESC) AS rn
                      FROM udp_user.dunning_profile_details@UDPRPT a
                     WHERE TO_CHAR(a.billable_account_id) = v_homes
                   )
             WHERE rn = 1;
        EXCEPTION
            WHEN NO_DATA_FOUND THEN
                note('No live dunning profile for HOMES id ' || v_homes);
            WHEN OTHERS THEN
                note('UDP profile: ' || SQLERRM);
        END;

        IF v_policy IS NOT NULL THEN
            BEGIN
                SELECT TO_CHAR(value)
                  INTO v_threshold
                  FROM udp_user.policy_rules@UDPRPT
                 WHERE TO_CHAR(policy_id) = v_policy
                   AND attribute_id = 122
                   AND ROWNUM = 1;
            EXCEPTION
                WHEN NO_DATA_FOUND THEN
                    NULL;
                WHEN OTHERS THEN
                    note('Threshold: ' || SQLERRM);
            END;
        END IF;

        IF v_dpd IS NOT NULL THEN
            BEGIN
                SELECT MAX(CASE WHEN service_type = 'DSL'   AND rn = 1 THEN service_id END),
                       MAX(CASE WHEN service_type = 'VOICE' AND rn = 1 THEN service_id END)
                  INTO v_dsl, v_voice
                  FROM (
                        SELECT UPPER(u.service_type) AS service_type,
                               TO_CHAR(u.service_id) AS service_id,
                               ROW_NUMBER() OVER (
                                   PARTITION BY UPPER(u.service_type)
                                   ORDER BY NVL(u.last_updated_date, DATE '1900-01-01') DESC, u.rowid
                               ) AS rn
                          FROM udp_user.service_details@UDPRPT u
                         WHERE TO_CHAR(u.dunning_profile_id) = v_dpd
                           AND UPPER(u.service_type) IN ('DSL', 'VOICE')
                       );
            EXCEPTION
                WHEN OTHERS THEN
                    note('DSL/VOICE: ' || SQLERRM);
            END;
        END IF;

        IF v_parent IS NOT NULL THEN
            v_chk_account := 'Y';
            BEGIN
                SELECT TO_CHAR(account_no), cu
                  INTO v_fx, v_cu
                  FROM (
                        SELECT a.account_no,
                               TRIM(b.dsquery) AS cu,
                               ROW_NUMBER() OVER (ORDER BY a.account_no DESC, a.rowid) AS rn
                          FROM external_id_acct_map@prdK6CAT a
                          JOIN server_definition@prdK6CAT b ON a.server_id = b.server_id
                         WHERE TO_CHAR(a.external_id) = v_parent
                           AND a.inactive_date IS NULL
                           AND a.external_id_type = 1
                       )
                 WHERE rn = 1;
                v_chk_cu := 'Y';
            EXCEPTION
                WHEN NO_DATA_FOUND THEN
                    NULL;
                WHEN OTHERS THEN
                    note('CU map: ' || SQLERRM);
            END;
        END IF;

        IF v_cu IS NOT NULL THEN
            v_link := 'M' || v_cu;
            IF v_cu LIKE '%DK6%' THEN
                v_chk_dk6 := 'Y';
            END IF;
            IF NOT valid_link(v_link) THEN
                note('Invalid DB link token: ' || v_link);
            ELSE
                BEGIN
                    EXECUTE IMMEDIATE
                        'SELECT MAX(CASE WHEN c.param_id = 10217 THEN c.param_value END),
                                MAX(CASE WHEN c.param_id = 1180  THEN c.param_value END),
                                MAX(CASE WHEN c.param_id = 1183  THEN c.param_value END)
                           FROM cmf_ext_data@' || v_link || ' c
                           JOIN customer_id_acct_map@' || v_link || ' ciam
                             ON c.account_no = ciam.account_no
                          WHERE ciam.external_id_type = 1
                            AND c.param_id IN (1180, 10217, 1183)
                            AND c.account_no = :p_acc'
                        INTO v_udp_tag, v_homes_tag, v_hms_tag
                        USING v_fx;
                EXCEPTION
                    WHEN OTHERS THEN
                        note('CMF tags: ' || SQLERRM);
                END;

                BEGIN
                    EXECUTE IMMEDIATE
                        'SELECT a.publish_date, a.resp
                           FROM bh_dunning_profile@' || v_link || ' a
                          WHERE a.account_no = :p_acc
                            AND a.action = ''PROFILE_CREATE''
                            AND a.publish_date = (
                                    SELECT MAX(b.publish_date)
                                      FROM bh_dunning_profile@' || v_link || ' b
                                     WHERE b.account_no = a.account_no
                                       AND b.action = ''PROFILE_CREATE''
                                )
                            AND ROWNUM = 1'
                        INTO v_bdp_date, v_bdp_resp
                        USING v_fx;
                    v_chk_bdp := 'Y';
                EXCEPTION
                    WHEN NO_DATA_FOUND THEN
                        NULL;
                    WHEN OTHERS THEN
                        note('BDP: ' || SQLERRM);
                END;

                IF v_chk_dk6 = 'Y' THEN
                    v_chk_bder := 'N';
                    v_chk_siebel := 'N';
                    BEGIN
                        EXECUTE IMMEDIATE
                            'SELECT TO_CHAR(MAX(b.bill_period))
                               FROM cmf@' || v_link || ' b
                              WHERE b.account_no = :p_acc'
                            INTO v_bill_period
                            USING v_fx;
                    EXCEPTION
                        WHEN OTHERS THEN
                            note('Bill period: ' || SQLERRM);
                    END;

                    BEGIN
                        EXECUTE IMMEDIATE
                            'SELECT NVL(SUM(cb.balance_due), 0) / 100
                               FROM cmf_balance@' || v_link || ' cb
                              WHERE cb.account_no = :p_acc
                                AND (cb.ppdd_date < SYSDATE OR cb.ppdd_date IS NULL)'
                            INTO v_overdue_fx
                            USING v_fx;
                    EXCEPTION
                        WHEN OTHERS THEN
                            note('Overdue: ' || SQLERRM);
                    END;

                    BEGIN
                        EXECUTE IMMEDIATE
                            'SELECT MAX(a.ppdd_date)
                               FROM cmf_balance@' || v_link || ' a
                              WHERE a.account_no = :p_acc
                                AND a.ppdd_date < SYSDATE'
                            INTO v_ppdd
                            USING v_fx;
                    EXCEPTION
                        WHEN OTHERS THEN
                            note('PPDD: ' || SQLERRM);
                    END;

                    BEGIN
                        EXECUTE IMMEDIATE
                            'SELECT action_bder, publish_date, service_external_id, imsi
                               FROM (
                                     SELECT a.requested_action || ''-'' || TRIM(a.recommended_by) AS action_bder,
                                            a.publish_date,
                                            TO_CHAR(a.service_external_id) AS service_external_id,
                                            TO_CHAR(a.imsi) AS imsi,
                                            ROW_NUMBER() OVER (
                                                ORDER BY a.publish_date DESC,
                                                         a.requested_action || ''-'' || TRIM(a.recommended_by) DESC,
                                                         a.rowid
                                            ) AS rn
                                       FROM bh_dunning_exposure_recommend@' || v_link || ' a
                                      WHERE a.account_no = :p_acc
                                        AND a.event_status IN (3, 10, 2)
                                        AND a.publish_date > SYSDATE - 180
                                    )
                              WHERE rn = 1'
                            INTO v_bder, v_bder_date, v_bder_svc, v_bder_imsi
                            USING v_fx;
                        v_chk_bder := 'Y';
                    EXCEPTION
                        WHEN NO_DATA_FOUND THEN
                            NULL;
                        WHEN OTHERS THEN
                            note('BDER: ' || SQLERRM);
                    END;

                    IF v_bder_svc IS NOT NULL OR v_bder_imsi IS NOT NULL THEN
                        BEGIN
                            EXECUTE IMMEDIATE
                                'SELECT (SELECT MAX(status_cd) FROM siebel.s_asset@hbsiebel WHERE serial_num = :svc),
                                        (SELECT MAX(status_cd) FROM siebel.s_asset@hbsiebel WHERE serial_num = :imsi),
                                        (SELECT MAX(status_cd) FROM siebel.s_asset@siebel   WHERE serial_num = :svc),
                                        (SELECT MAX(status_cd) FROM siebel.s_asset@siebel   WHERE serial_num = :imsi)
                                   FROM dual'
                                INTO v_hb_svc, v_hb_imsi, v_mob_svc, v_mob_imsi
                                USING v_bder_svc, v_bder_imsi, v_bder_svc, v_bder_imsi;
                            v_hb := NVL(v_hb_svc, 'NA') || ' _ ' || NVL(v_hb_imsi, 'NA');
                            v_mob := NVL(v_mob_svc, 'NA') || ' _ ' || NVL(v_mob_imsi, 'NA');
                            IF v_hb <> 'NA _ NA' THEN
                                v_siebel := v_hb;
                                v_sts_svc := v_hb_svc;
                                v_sts_imsi := v_hb_imsi;
                                v_siebel_src := 'HOMES';
                                v_chk_siebel := 'Y';
                            ELSIF v_mob <> 'NA _ NA' THEN
                                v_siebel := v_mob;
                                v_sts_svc := v_mob_svc;
                                v_sts_imsi := v_mob_imsi;
                                v_siebel_src := 'MOBILITY';
                                v_chk_siebel := 'Y';
                            END IF;
                        EXCEPTION
                            WHEN OTHERS THEN
                                note('Siebel: ' || SQLERRM);
                        END;
                    END IF;
                END IF;
            END IF;
        END IF;

        BEGIN
            SELECT handler_cfg, due_date, proc_inst_id, flow_src
              INTO v_handler, v_due, v_proc, v_flow_src
              FROM (
                    SELECT handler_cfg, due_date, proc_inst_id, flow_src
                      FROM (
                            SELECT a.handler_cfg_ AS handler_cfg,
                                   a.duedate_ AS due_date,
                                   b.proc_inst_id_ AS proc_inst_id,
                                   'TELUSER' AS flow_src,
                                   1 AS src_pri
                              FROM udp_teluser.act_ru_job@UDPRPT a
                              JOIN udp_teluser.act_hi_procinst@UDPRPT b
                                ON a.process_instance_id_ = b.proc_inst_id_
                             WHERE TO_CHAR(b.business_key_) = v_homes
                            UNION ALL
                            SELECT a.handler_cfg_, a.duedate_, b.proc_inst_id_, 'UDP_USER', 2
                              FROM udp_user.act_ru_job@UDPRPT a
                              JOIN udp_user.act_hi_procinst@UDPRPT b
                                ON a.process_instance_id_ = b.proc_inst_id_
                             WHERE TO_CHAR(b.business_key_) = v_homes
                           )
                     ORDER BY src_pri
                   )
             WHERE ROWNUM = 1;
            v_chk_flow := 'N';
        EXCEPTION
            WHEN NO_DATA_FOUND THEN
                v_chk_flow := 'Y';
            WHEN OTHERS THEN
                note('Workflow: ' || SQLERRM);
        END;
    END IF;

    IF REGEXP_LIKE(TRIM(v_homes_tag), '^[0-9]+(\.[0-9]+)?$') THEN
        v_htag_num := TO_NUMBER(TRIM(v_homes_tag));
    END IF;

    IF v_found THEN
        v_remarks := CASE
                   WHEN v_bder LIKE 'TD-COL%' AND v_htag_num = 2
                       THEN 'Already Suspended through Collection and Unbundled from Homes'
                   WHEN v_bder LIKE 'TD-UDP%' OR v_bder LIKE 'TD-COL%'
                       THEN 'Already Suspended'
                   WHEN v_bder LIKE 'TD-BARSAFE%' OR v_bder LIKE 'TD-QUERY%'
                       THEN 'Already Suspended through Safecustody'
                   WHEN v_bder LIKE 'OGB-REMOVE%' AND v_udp_overdue <= 0
                       THEN 'Payment received and Unbarred'
                   WHEN v_bder LIKE 'TD-REMOVE%' AND v_udp_overdue <= 0
                       THEN 'Payment received and RESUMED'
                   WHEN v_bder LIKE 'TD-REMOVE%' AND v_siebel LIKE 'Suspended%'
                       THEN 'Suspended at Sieble but Mismatch in Bder'
                   WHEN v_htag_num = 2 AND v_bder LIKE 'TD-UDP%'
                       THEN 'Unbundled from Homes , So Disconnection/RESUMPTION to be taken through LOB'
                   WHEN v_htag_num = 1 AND v_bder LIKE 'TD-UDP%'
                       THEN 'Bundled under Homes , So take Disconnection/RESUMPTION through Black ID'
                   WHEN v_htag_num = 2 AND v_bder LIKE 'OGB-UDP%'
                       THEN 'Unbundled from Homes , So Suspension/Unbarring to be taken through LOB'
                   WHEN v_bder LIKE 'PD%'
                       THEN 'Already disconnected'
                   WHEN v_bder LIKE 'OGB-REMOVE-OCB%'
                       THEN 'Already Unbarred through OCB'
                   WHEN v_bder LIKE 'TD-REMOVE-OCB%' OR v_bder LIKE 'TD-REMOVE-BMF%'
                       THEN 'Already RESUMED through OCB'
                   WHEN v_bder LIKE 'TD-SADMIN%'
                       THEN 'Voluntary Suspended through SADMIN'
                   WHEN v_bder LIKE 'TD-FMS%'
                       THEN 'Suspended through FMS'
                   WHEN v_bder LIKE 'TD-A%'
                       THEN 'Suspended through OLMID'
                   WHEN v_bder LIKE 'TD-COM%'
                       THEN 'Suspended through COM'
                   WHEN v_bder LIKE 'PD-SADMIN%'
                       THEN 'Voluntary Diconnected through SADMIN'
                   WHEN v_bder LIKE 'TD-UDP%'
                       THEN 'Already Suspended'
                   WHEN v_bder LIKE 'OGB-UDP%'
                       THEN 'Already Barred'
                   WHEN v_bder LIKE 'TD-REMOVE-UDP%'
                       THEN 'Already RESUMED'
                   WHEN v_bder LIKE 'OGB-REMOVE-UDP%'
                       THEN 'Already UNBARRED'
                   WHEN v_bder LIKE 'TD-REMOVE-COL%'
                       THEN 'Already RESUMED through COL'
                   WHEN v_bder LIKE 'OGB-REMOVE-COL%'
                       THEN 'Already UNBARRED through COL'
                   WHEN v_bder LIKE 'OGB-REMOVE-ADJ%'
                       THEN 'Already UNBARRED through ADJ'
                   WHEN v_bder LIKE 'TD-REMOVE-ADJ%'
                       THEN 'Already RESUMED through ADJ'
                   WHEN v_htag_num = 1
                       THEN 'Black profile to be reopen'
                   WHEN v_status_id NOT IN (2, 12)
                       THEN 'Work FLow is sitting on ' || v_handler
                   WHEN v_status_id IS NULL
                       THEN 'Validate the Profile'
                   ELSE 'Validate the Profile' || v_handler
               END;
    ELSE
        v_remarks := 'Validate the Profile';
    END IF;

    IF v_htag_num IN (1, 2) THEN
        v_chk_htag := 'Y';
    ELSIF v_homes_tag IS NOT NULL THEN
        v_chk_htag := 'N';
    END IF;

    IF v_status_id IN (2, 12) THEN
        v_chk_status := 'Y';
    ELSIF v_status_id IS NOT NULL THEN
        v_chk_status := 'N';
    END IF;

    IF v_excl_start IS NOT NULL AND v_excl_end IS NOT NULL THEN
        IF SYSDATE BETWEEN v_excl_start AND v_excl_end THEN
            v_chk_excl := 'N';
        ELSE
            v_chk_excl := 'Y';
        END IF;
    END IF;

    IF v_udp_overdue > 0 THEN
        v_chk_overdue := 'Y';
    ELSIF v_udp_overdue <= 0 THEN
        v_chk_overdue := 'N';
    END IF;

    IF v_id IN (v_service_id, v_svc_acct, v_parent, v_homes, v_dsl, v_voice) THEN
        v_chk_on_prof := 'Y';
    END IF;

    v_result := CASE
                    WHEN v_chk_profile = 'N' THEN 'FAIL'
                    WHEN v_chk_account = 'N' OR v_chk_cu = 'N' THEN 'GAP'
                    WHEN v_remarks LIKE 'Validate%'
                      OR v_remarks LIKE 'Black profile%'
                      OR v_remarks LIKE 'Work FLow%'
                      OR v_remarks LIKE 'Unbundled%'
                      OR v_remarks LIKE 'Bundled%'
                      OR v_remarks LIKE 'Suspended at Sieble%'
                        THEN 'REVIEW'
                    ELSE 'OK'
                END;

    INSERT INTO RECO4_SVC_VALID (
        service_id_in, loaded_at, matched_on, profile_source, service_id, service_type,
        service_account_id, parent_service_account, account_id, homes_id, bf_event_id,
        dunning_profile_id, fx_account_no, cu_name, udp_mig_tag, homes_tag, hms_tag,
        bdp_publish_date, bdp_resp, bill_period, overdue_fx, ppdd_date, bder_action,
        bder_publish_date, bder_service_id, bder_imsi, status_seibel, status_service,
        status_imsi, siebel_source, udp_dpd, dunning_status_id, lob_id,
        udp_last_updated_date, udp_end_date, deposit, exclusion_start_date,
        exclusion_end_date, exclusion_day, udp_overdue, policy_id, threshold_value,
        dsl_service_id, voice_service_id, handler_cfg, due_date, proc_inst_id,
        workflow_source, ops_remarks, chk_profile, chk_account, chk_cu, chk_dk6,
        chk_homes_tag, chk_bdp, chk_bder, chk_siebel, chk_dunning_status, chk_exclusion,
        chk_overdue, chk_workflow, chk_service_on_profile, valid_result, step_error
    ) VALUES (
        v_id, SYSDATE, v_matched_on, v_source, v_service_id, v_service_type,
        v_svc_acct, v_parent, v_parent, v_homes, v_homes,
        NVL(v_dpd, v_profile), v_fx, v_cu, v_udp_tag, v_homes_tag, v_hms_tag,
        v_bdp_date, v_bdp_resp, v_bill_period, v_overdue_fx, v_ppdd, v_bder,
        v_bder_date, v_bder_svc, v_bder_imsi, v_siebel, v_sts_svc,
        v_sts_imsi, v_siebel_src, NVL(v_dpd, v_profile), v_status_id, v_lob,
        v_udp_updated, v_udp_end, v_deposit, v_excl_start,
        v_excl_end, v_excl_day, v_udp_overdue, v_policy, v_threshold,
        v_dsl, v_voice, v_handler, v_due, v_proc,
        v_flow_src, v_remarks, v_chk_profile, v_chk_account, v_chk_cu, v_chk_dk6,
        v_chk_htag, v_chk_bdp, v_chk_bder, v_chk_siebel, v_chk_status, v_chk_excl,
        v_chk_overdue, v_chk_flow, v_chk_on_prof, v_result, v_err
    );
    COMMIT;
EXCEPTION
    WHEN OTHERS THEN
        ROLLBACK;
        RAISE;
END RECO4_SVC_VALID_PROC;
/

CREATE OR REPLACE PROCEDURE RECO4_SVC_VALID_LOAD
AS
BEGIN
    FOR r IN (SELECT service_id FROM RECO4_SVC_VALID_IN) LOOP
        RECO4_SVC_VALID_PROC(r.service_id);
    END LOOP;
END RECO4_SVC_VALID_LOAD;
/
