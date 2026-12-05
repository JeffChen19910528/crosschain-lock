// SPDX-License-Identifier: MIT
pragma solidity ^0.8.20;

/**
 * @title LockBridge
 * @dev 來源鏈側：接受用戶鎖定資產，發出 CrossChainRequest 事件。
 *      Oracle 讀取此事件後，在目標鏈觸發釋放，再批次回呼 confirmReleaseBatch。
 *      nonce 嚴格遞增，requestId 綁定 chainId 與合約地址，跨鏈／跨部署不會碰撞。
 */
contract LockBridge {
    enum Status { None, Locked, Released }

    address public immutable oracle;
    uint256 public nextNonce;                    // 嚴格遞增 nonce

    // requestId => 狀態。其餘欄位（sender/amount/target）以事件保存，不重複寫入 storage
    mapping(bytes32 => Status) public requestStatus;

    event CrossChainRequest(
        bytes32 indexed requestId,
        address indexed sender,
        uint256 amount,
        uint256 nonce,
        address targetAddress
    );

    event ReleaseConfirmed(bytes32 indexed requestId);

    modifier onlyOracle() {
        require(msg.sender == oracle, "Not oracle");
        _;
    }

    constructor(address _oracle) {
        require(_oracle != address(0), "Invalid oracle");
        oracle = _oracle;
    }

    /**
     * @dev 鎖定 ETH 並發送跨鏈請求
     * @param targetAddress 目標鏈上的接收地址
     */
    function lockAndBridge(address targetAddress) external payable {
        require(msg.value > 0, "Amount must be > 0");
        require(targetAddress != address(0), "Invalid target");

        uint256 currentNonce = nextNonce++;
        bytes32 requestId = keccak256(
            abi.encode(block.chainid, address(this), msg.sender, targetAddress, msg.value, currentNonce)
        );

        requestStatus[requestId] = Status.Locked;

        emit CrossChainRequest(requestId, msg.sender, msg.value, currentNonce, targetAddress);
    }

    /**
     * @dev Oracle 批次確認釋放完成。冪等：未知或已確認的 id 直接略過，
     *      讓 Oracle 重啟後重放同一批不會整批失敗。
     */
    function confirmReleaseBatch(bytes32[] calldata requestIds) external onlyOracle {
        for (uint256 i = 0; i < requestIds.length; i++) {
            bytes32 id = requestIds[i];
            if (requestStatus[id] != Status.Locked) continue;
            requestStatus[id] = Status.Released;
            emit ReleaseConfirmed(id);
        }
    }

    function getBalance() external view returns (uint256) {
        return address(this).balance;
    }
}
